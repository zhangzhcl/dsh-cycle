#!/usr/bin/env node
// Launch the upstream `dsh` CLI with the dsh-pi overlay. The launcher always
// lives upstream; this script only fixes cwd and the `--patch` argument.
//
//   pnpm dev                                  -> dsh web --patch <overlay>
//   pnpm dev -- --profile headless "task"     -> dsh --profile headless "task" --patch <overlay>
//   pnpm dev -- web --dump-config             -> compose and print the tree, then exit
import { spawn } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const piRoot = resolve(here, '..')
const upstream = resolve(piRoot, '..')
const overlay = resolve(piRoot, 'profile', 'pi.cordis.yml')

const forwarded = process.argv.slice(2)
const appArgs = forwarded.length === 0 ? ['web'] : forwarded

// Same source launch as the upstream `start:web` script.
const child = spawn(
  process.execPath,
  ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', ...appArgs, '--patch', overlay],
  { cwd: upstream, stdio: 'inherit' },
)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}

child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
