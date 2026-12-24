#!/usr/bin/env node
// Install the overlay into a dsh profile's cordis.patch.yml so the plain
// upstream launcher (`pnpm dsh web`, `pnpm run dev:web`, `dsh --profile ...`)
// picks it up without `--patch`. The block is delimited by marker comments and
// replaced in place on re-run; the original file is backed up once.
//
//   node scripts/install-overlay.mjs                    # $DSH_HOME/profiles/web
//   node scripts/install-overlay.mjs --profile headless
//   node scripts/install-overlay.mjs --home             # $DSH_HOME/cordis.patch.yml, every profile
//   node scripts/install-overlay.mjs --dry-run
//   node scripts/install-overlay.mjs --remove
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const label = resolve(root).split(/[\\/]/).pop() ?? 'harness-overlay'
const overlayPath = join(root, 'profile', 'cycle.cordis.yml')
// Same default home as scripts/dev.mjs; see the note there.
const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh-dev')

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const remove = args.includes('--remove')
const home = args.includes('--home')
const profileIndex = args.indexOf('--profile')
const profile = profileIndex === -1 ? 'web' : args[profileIndex + 1]
const target = home ? join(dshHome, 'cordis.patch.yml') : join(dshHome, 'profiles', profile, 'cordis.patch.yml')

const begin = `# >>> ${label} overlay (managed by ${label}/scripts/install-overlay.mjs)`
const end = `# <<< ${label} overlay`

/** Rewrite patch-relative insert names to absolute file URLs so the block works from any profile location. */
function overlayBlock() {
  const text = readFileSync(overlayPath, 'utf8')
  return text
    .split('\n')
    .map((line) => {
      const match = /^(\s*name:\s*)('|")?(\.\.?\/[^'"\s]+)('|")?\s*$/.exec(line)
      if (match === null) return line
      const [, prefix, open, relative, close] = match
      const url = pathToFileURL(resolve(dirname(overlayPath), relative)).href
      const quote = open ?? ''
      return `${prefix}${quote}${url}${close ?? quote}`
    })
    .join('\n')
    .trimEnd()
}

if (!existsSync(target) && !remove) {
  if (dryRun) {
    process.stdout.write(`[install-overlay] would create ${target}\n`)
    process.exit(0)
  }
  writeFileSync(target, '', 'utf8')
}

const existing = existsSync(target) ? readFileSync(target, 'utf8') : ''
const beginPattern = new RegExp(`^# >>> .* overlay \\(managed by .*\\)$`, 'm')
const lines = existing.split('\n')
const start = lines.findIndex(line => beginPattern.test(line))
let rest = existing
if (start !== -1) {
  const stop = lines.findIndex((line, index) => index > start && /^# <<< .* overlay$/.test(line))
  if (stop === -1) throw new Error(`${target}: overlay block has no end marker`)
  rest = [...lines.slice(0, start), ...lines.slice(stop + 1)].join('\n').replace(/^\n+/, '')
}

const next = remove
  ? rest
  : `${rest.trimEnd()}${rest.trim() === '' ? '' : '\n\n'}${begin}\n${overlayBlock()}\n${end}\n`

process.stdout.write(`[install-overlay] target: ${target}\n`)
process.stdout.write(`[install-overlay] mode:   ${remove ? 'remove' : dryRun ? 'dry-run' : 'install'}\n`)
if (dryRun) {
  process.stdout.write(`--- resulting file ---\n${next}`)
  process.exit(0)
}
if (existsSync(target) && existing !== next) copyFileSync(target, `${target}.bak-${Date.now()}`)
writeFileSync(target, next, 'utf8')
process.stdout.write(`[install-overlay] ${remove ? 'removed' : 'installed'}; ${remove ? 'the upstream launcher no longer applies the overlay' : `plain \`dsh ${profile}\` from the upstream root now applies it`}\n`)
