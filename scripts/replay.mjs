#!/usr/bin/env node
// Compatibility oracle: replay recorded upstream sessions (snapshots/session)
// through `dsh --profile headless` twice, once with the upstream driver and
// once with the pi-style driver, then compare the two persisted event
// sequences. The model script comes from the recording itself (dsh-llm-replay),
// so both runs are keyless and deterministic. Comparing against a fresh
// upstream run rather than against the recording isolates driver differences
// from fixture drift and plugin-side differences.
//
//   node scripts/replay.mjs                      # curated simple scenarios
//   node scripts/replay.mjs tool-call-turn ...   # named scenarios
//   node scripts/replay.mjs --verbose --keep     # show output, keep temp dirs
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  materializeProfilePatch,
  parseSnapshotManifest,
  REPLAY_CREDENTIAL_ENV,
  sessionFixtureNames,
  latestPersistedSessionPaths,
} from '@deepseek-ai/dsh-session-snapshot'
import { runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'

const here = fileURLToPath(new URL('.', import.meta.url))
const piRoot = resolve(here, '..')
const upstream = resolve(piRoot, '..')
const snapshotsRoot = join(upstream, 'snapshots', 'session')
const dshBin = join(upstream, 'apps', 'cli', 'src', 'bin.ts')
const tsconfigPath = join(upstream, 'tsconfig.base.json')
const piOverlay = join(piRoot, 'profile', 'pi.cordis.yml')

const args = process.argv.slice(2)
const verbose = args.includes('--verbose')
const keep = args.includes('--keep')
const requested = args.filter(arg => !arg.startsWith('--'))
const DEFAULT_SCENARIOS = ['text-turn', 'tool-call-turn', 'complete-prompt-in-history', 'bash-tool-turn', 'deepseek-content-refusal', 'deepseek-messages-empty-text-history']

/** Events the driver itself authors; titles, context and registry notices are plugin-owned and excluded. */
const CORE_EVENTS = new Set(['turn/start', 'step/start', 'user/message', 'assistant/message', 'assistant/attempt', 'tool/call', 'tool/result', 'step/end', 'turn/end'])

function records(log) {
  return log.split(/\r?\n/).filter(line => line.trim() !== '').map(line => JSON.parse(line))
}

function taskFromSession(log) {
  const text = value => {
    if (value === null || typeof value !== 'object') return undefined
    if (value.source?.kind !== 'user' || !Array.isArray(value.content)) return undefined
    const block = value.content[0]
    return value.content.length === 1 && block?.type === 'text' && typeof block.text === 'string' ? block.text : undefined
  }
  for (const record of records(log)) {
    if (record.type !== 'agent/inbox/spliced') continue
    for (const message of record.data?.inserted ?? []) {
      const task = text(message)
      if (task !== undefined) return task
    }
  }
  for (const record of records(log)) {
    if (record.type !== 'user/message') continue
    const task = text(record.data)
    if (task !== undefined) return task
  }
  return undefined
}

function modelFromSession(log) {
  for (const record of records(log)) {
    if (record.type !== 'request/header') continue
    const config = record.data?.header?.config
    if (typeof config?.provider === 'string' && typeof config.model === 'string') return { provider: config.provider, model: config.model }
  }
  return undefined
}

function lastTurnReason(log) {
  return records(log).filter(record => record.type === 'turn/end').map(record => record.data?.reason).at(-1)
}

function typeSequence(log) {
  return records(log).map(record => record.type)
}

function coreSequence(log) {
  return typeSequence(log).filter(type => CORE_EVENTS.has(type))
}

/** Structural invariants a downstream consumer relies on, independent of exact event counts. */
function structuralProblems(log) {
  const problems = []
  const calls = new Map()
  const results = new Set()
  let openTurn = false
  let openStep = false
  let turnNumber = 0
  for (const event of records(log)) {
    switch (event.type) {
      case 'turn/start':
        if (openTurn) problems.push('nested turn/start')
        openTurn = true
        turnNumber = event.data.turn
        break
      case 'turn/end':
        if (!openTurn) problems.push('turn/end without turn/start')
        if (event.data.turn !== turnNumber) problems.push(`turn/end number ${event.data.turn} != ${turnNumber}`)
        openTurn = false
        break
      case 'step/start':
        if (!openTurn) problems.push('step/start outside a turn')
        if (openStep) problems.push('nested step/start')
        openStep = true
        break
      case 'step/end':
        if (!openStep) problems.push('step/end without step/start')
        openStep = false
        break
      case 'tool/call':
        calls.set(event.data.callId, (calls.get(event.data.callId) ?? 0) + 1)
        break
      case 'tool/result':
        results.add(event.data.message?.toolCallId)
        break
      default:
    }
  }
  if (openTurn) problems.push('unterminated turn')
  if (openStep) problems.push('unterminated step')
  for (const id of calls.keys()) if (!results.has(id)) problems.push(`tool/call ${id} has no tool/result`)
  return problems
}

function firstDivergence(expected, actual) {
  let i = 0
  while (i < expected.length && expected[i] === actual[i]) i += 1
  return `at ${i}: baseline ${expected.slice(i, i + 5).join(' > ') || '<end>'} | pi ${actual.slice(i, i + 5).join(' > ') || '<end>'}`
}

async function readManifest(dir) {
  const path = join(dir, 'snapshot.yml')
  if (!existsSync(path)) return undefined
  return parseSnapshotManifest(await readFile(path, 'utf8'), path)
}

/** Run one scenario once and return the persisted parent log. */
async function runOnce(label, scenario, withPiDriver) {
  const { dir, manifest, fixtureFiles, fixturePath, fixtureLog, task, model } = scenario
  // Same patch layering as the upstream headless snapshot suite; the pi overlay is last.
  const compositionOwner = manifest.composition === 'default' ? join(snapshotsRoot, 'text-turn') : join(snapshotsRoot, manifest.composition)
  const patchSources = [
    join(snapshotsRoot, 'text-turn', 'cordis.yml'),
    join(compositionOwner, 'cordis.snapshot.yml'),
    ...(model === undefined ? [] : [join(snapshotsRoot, 'text-turn', 'model.cordis.yml')]),
    ...(existsSync(join(dir, 'runtime.cordis.yml')) ? [join(dir, 'runtime.cordis.yml')] : []),
    ...(withPiDriver ? [piOverlay] : []),
  ]
  const patchRoot = '.snapshot-patches'
  const patches = patchSources.map((source, index) => join(patchRoot, `${String(index)}-${basename(source)}`))
  const reason = lastTurnReason(fixtureLog)
  const expectedExitCode = reason === undefined || reason.kind === 'completed' ? 0 : 1
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-pi-replay-'))
  let result
  try {
    result = await runLoaderSmoke({
      label: `${label} ${scenario.name}`,
      cwd,
      binScript: dshBin,
      sourceImport: 'tsx/esm',
      configPath: join(snapshotsRoot, 'text-turn', 'cordis.yml'),
      binArgs: ['--profile', 'headless', ...patches.flatMap(file => ['--patch', file]), task],
      tsconfigPath,
      expectedExitCode,
      env: {
        ...REPLAY_CREDENTIAL_ENV,
        DSH_SNAPSHOT: 'replay',
        ...(model === undefined ? {} : { DSH_SNAPSHOT_PROVIDER: model.provider, DSH_SNAPSHOT_MODEL: model.model }),
        DSH_SNAPSHOT_FILE: fixturePath,
        ...(fixtureFiles.length > 1 ? { DSH_SNAPSHOT_CHILD_FILES: fixtureFiles.slice(1).map(file => join(dir, file)).join(delimiter) } : {}),
        ...(manifest.replay?.override === true ? { DSH_SNAPSHOT_OVERRIDE: join(dir, 'replay.override.json') } : {}),
        ...(manifest.permission === undefined ? {} : { DSH_PERMISSION_MODE: manifest.permission }),
        ...(manifest.environment ?? {}),
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
        DSH_TELEMETRY_DISABLED: '1',
      },
      prepare: async (workDir) => {
        await mkdir(join(workDir, patchRoot), { recursive: true })
        patchSources.forEach((source, index) => { materializeProfilePatch(source, workDir, 'headless', join(workDir, patchRoot), index) })
      },
    })
  } catch (error) {
    await rm(cwd, { recursive: true, force: true })
    throw error
  }
  if (verbose) process.stdout.write(`--- ${label} stdout ---\n${result.stdout}--- ${label} stderr ---\n${result.stderr}`)
  const sessionsRoot = join(cwd, '.dsh', 'sessions')
  const files = latestPersistedSessionPaths(await readdir(sessionsRoot, { recursive: true }))
  const logs = await Promise.all(files.map(async file => readFile(join(sessionsRoot, file), 'utf8')))
  if (keep) process.stdout.write(`[replay] kept ${label}: ${cwd}\n`)
  else await rm(cwd, { recursive: true, force: true })
  return logs[0] ?? ''
}

async function main() {
  const names = requested.length > 0 ? requested : DEFAULT_SCENARIOS
  let failed = 0
  for (const name of names) {
    const dir = join(snapshotsRoot, name)
    const manifest = await readManifest(dir)
    if (manifest === undefined || manifest.profile !== 'headless' || manifest.composition === undefined) {
      process.stdout.write(`[replay] SKIP ${name}: not a headless composition scenario\n`)
      continue
    }
    if (manifest.platform === 'posix' && process.platform === 'win32') {
      process.stdout.write(`[replay] SKIP ${name}: posix only\n`)
      continue
    }
    if (manifest.workspace?.setup !== undefined) {
      process.stdout.write(`[replay] SKIP ${name}: needs the upstream workspace setup ${manifest.workspace.setup}\n`)
      continue
    }
    const fixtureFiles = sessionFixtureNames(await readdir(dir))
    const fixturePath = join(dir, fixtureFiles[0])
    const fixtureLog = await readFile(fixturePath, 'utf8')
    const task = taskFromSession(fixtureLog) ?? manifest.input?.task
    if (task === undefined) {
      process.stdout.write(`[replay] SKIP ${name}: no task in fixture\n`)
      continue
    }
    const scenario = { name, dir, manifest, fixtureFiles, fixturePath, fixtureLog, task, model: modelFromSession(fixtureLog) }
    process.stdout.write(`[replay] ${name}: ${fixtureFiles.length} role(s), model ${scenario.model?.provider ?? '?'}/${scenario.model?.model ?? '?'}\n`)

    let baselineLog
    let piLog
    try {
      baselineLog = await runOnce('baseline', scenario, false)
      piLog = await runOnce('pi', scenario, true)
    } catch (error) {
      failed += 1
      process.stdout.write(`[replay] FAIL ${name}: launch failed\n${String(error).slice(0, 2000)}\n`)
      continue
    }

    const baselineTypes = typeSequence(baselineLog)
    const piTypes = typeSequence(piLog)
    const baselineCore = coreSequence(baselineLog)
    const piCore = coreSequence(piLog)
    const problems = structuralProblems(piLog)
    const reasonEqual = JSON.stringify(lastTurnReason(baselineLog)) === JSON.stringify(lastTurnReason(piLog))
    const assistantEqual = baselineTypes.filter(type => type === 'assistant/message').length === piTypes.filter(type => type === 'assistant/message').length
    const exact = JSON.stringify(baselineTypes) === JSON.stringify(piTypes)
    const core = JSON.stringify(baselineCore) === JSON.stringify(piCore)
    const ok = problems.length === 0 && reasonEqual && assistantEqual && core
    process.stdout.write(`[replay] ${ok ? 'ok  ' : 'FAIL'} ${name}: vs upstream driver core=${core} exact=${exact} reason=${reasonEqual ? 'same' : 'DIFFERENT'} structural=${problems.length === 0 ? 'ok' : problems.join('; ')}\n`)
    process.stdout.write(`        vs recording: core=${JSON.stringify(coreSequence(fixtureLog)) === JSON.stringify(piCore)}\n`)
    if (!exact) process.stdout.write(`        full-sequence divergence ${firstDivergence(baselineTypes, piTypes)}\n`)
    if (!core) process.stdout.write(`        CORE divergence ${firstDivergence(baselineCore, piCore)}\n`)
    if (!ok) failed += 1
  }
  process.exit(failed === 0 ? 0 : 1)
}

await main()
