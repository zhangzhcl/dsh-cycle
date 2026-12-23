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

// `--patch` is a launcher option and must precede the app command's own
// options (`dsh web --no-open --patch x` is rejected as an unknown option),
// so it goes right after the subcommand or the `--profile <name>` pair.
const withPatch = appArgs[0] === '--profile'
  ? [appArgs[0], appArgs[1], '--patch', overlay, ...appArgs.slice(2)]
  : appArgs[0]?.startsWith('-') === false
    ? [appArgs[0], '--patch', overlay, ...appArgs.slice(1)]
    : ['--patch', overlay, ...appArgs]

// Same source launch as the upstream `start:web` script.
const child = spawn(
  process.execPath,
  ['--import', 'tsx/esm', 'apps/cli/src/bin.ts', ...withPatch],
  { cwd: upstream, stdio: 'inherit' },
)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}

child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
