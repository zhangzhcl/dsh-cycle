#!/usr/bin/env node
// Keyless end-to-end smoke test of the pi-style driver: run one headless task
// with the pi overlay plus the mock model route, in a throwaway DSH home, and
// check the NDJSON event stream carries a `final` event with the mock reply.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const piRoot = resolve(here, '..')
const upstream = resolve(piRoot, '..')
const cycleOverlay = resolve(piRoot, 'profile', 'cycle.cordis.yml')
const smokeOverlay = resolve(piRoot, 'profile', 'smoke.cordis.yml')
const reply = 'dsh-cycle smoke: the pi-style loop completed a tool round trip.'

const home = mkdtempSync(resolve(tmpdir(), 'dsh-cycle-smoke-'))
let failed = false
try {
  const run = spawnSync(
    process.execPath,
    [
      '--import', 'tsx/esm', 'apps/cli/src/bin.ts',
      '--profile', 'headless',
      '--patch', cycleOverlay, '--patch', smokeOverlay,
      'Reply with exactly: hello', '--json',
    ],
    { cwd: upstream, encoding: 'utf8', env: { ...process.env, DSH_HOME: home }, timeout: 180_000 },
  )
  const out = run.stdout ?? ''
  const err = run.stderr ?? ''
  if (process.argv.includes('--verbose')) {
    process.stdout.write(`--- stdout ---\n${out}\n--- stderr ---\n${err}\n`)
  }
  const events = out.split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line) } catch { return { type: 'unparsed', line } }
  })
  const types = events.map(event => event.type)
  const final = events.find(event => event.type === 'final')
  const checks = [
    ['process exited 0', run.status === 0],
    ['stream opens with `session`', types[0] === 'session'],
    ['stream closes with `final`', types.at(-1) === 'final'],
    ['model requested a tool call', types.includes('tool_call')],
    ['turn ran two steps', events.filter(event => event.type === 'status' && event.phase === 'step_start').length === 2],
    ['final carries the mock reply', JSON.stringify(final ?? '').includes(reply)],
    ['turn completed', JSON.stringify(final ?? '').includes('"kind":"completed"')],
    ['no startup error on stderr', !/an agent factory is already registered|ERR_MODULE_NOT_FOUND|Cannot find|is not a function|invalid config/i.test(err)],
    ['upstream agent-loop stayed inactive', !/agent-loop/.test(err)],
  ]
  for (const [label, ok] of checks) {
    process.stdout.write(`[dsh-cycle smoke] ${ok ? 'ok  ' : 'FAIL'} ${label}\n`)
    failed ||= !ok
  }
  if (failed && !process.argv.includes('--verbose')) {
    process.stdout.write(`--- stderr ---\n${err}\n--- last events ---\n${out.split('\n').slice(-6).join('\n')}\n`)
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
