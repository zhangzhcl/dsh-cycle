#!/usr/bin/env node
// Compatibility check after an upstream sync: build dsh-cycle (a type error means
// a seam this code depends on changed), then compose the profile with the
// overlay and confirm the plugin tree looks right. Passing both means no code
// change is needed for the new upstream version.
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const piRoot = resolve(here, '..')
const upstream = resolve(piRoot, '..')
const overlay = resolve(piRoot, 'profile', 'cycle.cordis.yml')

function run(label, command, args, cwd) {
  process.stdout.write(`\n[dsh-cycle verify] ${label}\n`)
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.status !== 0) {
    process.stderr.write(`[dsh-cycle verify] FAILED: ${label}\n`)
    process.exit(result.status ?? 1)
  }
}

run('typecheck + build (tsc -b)', process.execPath, [resolve(upstream, 'node_modules', 'typescript', 'bin', 'tsc'), '-b'], piRoot)
for (const project of ['packages/agent-loop/tsconfig.tests.json', 'packages/tool-kit/tsconfig.tests.json']) {
  run(`typecheck tests (${project})`, process.execPath, [resolve(upstream, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', project], piRoot)
}

// Compose the tree without booting it and keep the output for inspection.
const dump = spawnSync(
  process.execPath,
  ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'web', '--dump-config', '--patch', overlay],
  { cwd: upstream, encoding: 'utf8' },
)
const composed = `${dump.stdout ?? ''}${dump.stderr ?? ''}`
process.stdout.write(composed)

const checks = [
  ['upstream agent-loop is disabled', /- id: agent-loop\s*\n\s+name: '@deepseek-ai\/dsh-agent-loop'\s*\n\s+disabled: true/],
  ['tool-agent-team is disabled', /- id: tool-agent-team\s*\n\s+name: [^\n]*\n\s+disabled: true/],
  ['tool-jobs is disabled', /- id: tool-jobs\s*\n\s+name: [^\n]*\n\s+disabled: true/],
  ['tool-goal is disabled', /- id: tool-goal\s*\n\s+name: [^\n]*\n\s+disabled: true/],
  ['agent-loop-cycle is in the tree', /- id: agent-loop-cycle\s*\n\s+name: file:\/\/\/[^\n]*agent-loop\/lib\/index\.js/],
  ['tool-kit is in the tree', /- id: tool-kit\s*\n\s+name: file:\/\/\/[^\n]*tool-kit\/lib\/index\.js/],
  ['no unmatched patch target warning', (text) => !/does not exist|not found|unmatched/i.test(text)],
]
let failed = false
for (const [label, check] of checks) {
  const ok = typeof check === 'function' ? check(composed) : check.test(composed)
  process.stdout.write(`[dsh-cycle verify] ${ok ? 'ok  ' : 'FAIL'} ${label}\n`)
  failed ||= !ok
}
if (dump.status !== 0) {
  process.stderr.write(`[dsh-cycle verify] FAILED: --dump-config exited with ${dump.status}\n`)
  failed = true
}
process.exit(failed ? 1 : 0)
