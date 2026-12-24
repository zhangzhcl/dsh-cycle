#!/usr/bin/env node
// Build this workspace incrementally (no-op when nothing changed, a second or
// so), then launch the upstream `dsh` CLI with the overlay. The launcher always
// lives upstream; this script only fixes cwd, the build, and the `--patch`.
//
//   pnpm dev                                  # build, then dsh web --patch <overlay>
//   pnpm dev -- --profile headless "task"     # other profiles
//   pnpm dev -- web --no-open --dump-config   # forwarded options
//   pnpm dev -- --skip-build -- web           # skip the incremental build
//
// DSH_HOME defaults to ~/.dsh-dev so a source build never rewrites the product
// data of an installed Desktop or npm dsh that shares ~/.dsh (the workspace and
// schedule storage domains are versioned, and an older app refuses a file a
// newer build rewrote). Set DSH_HOME explicitly to share another home.
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const upstream = resolve(root, '..')
const overlay = resolve(root, 'profile', 'cycle.cordis.yml')

const forwarded = process.argv.slice(2).filter(arg => arg !== '--skip-build')
const appArgs = forwarded.length === 0 ? ['web'] : forwarded

if (!process.argv.slice(2).includes('--skip-build')) {
  const tsc = resolve(upstream, 'node_modules', 'typescript', 'bin', 'tsc')
  const build = spawnSync(process.execPath, [tsc, '-b'], { cwd: root, stdio: 'inherit' })
  if (build.status !== 0) {
    process.stderr.write('[dev] build failed; run with --skip-build to launch the previous lib/ anyway\n')
    process.exit(build.status ?? 1)
  }
}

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
  { cwd: upstream, stdio: 'inherit', env: { ...process.env, DSH_HOME: process.env.DSH_HOME ?? join(homedir(), '.dsh-dev') } },
)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}

child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
