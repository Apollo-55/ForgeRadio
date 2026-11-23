// Setzt eine neue Version überall und schließt den Abschnitt „Unveröffentlicht“ im Changelog.
// Benutzt vom GitHub-Workflow „Version veröffentlichen“ (.github/workflows/release.yml).
//   node tools/release.mjs patch|minor|major|<x.y.z> [--notes <datei>]
//   node tools/release.mjs --check      prüft nur, ob alle Versionsangaben übereinstimmen
// Ändert: server/package.json (Quelle der Wahrheit), server/package-lock.json, module/module.json,
// CHANGELOG.md.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export function nextVersion(current, bump) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current)
  if (!m) throw new Error(`Aktuelle Version „${current}“ ist nicht x.y.z`)
  const [major, minor, patch] = m.slice(1).map(Number)
  if (bump === 'major') return `${major + 1}.0.0`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`
  const t = /^(\d+)\.(\d+)\.(\d+)$/.exec(bump ?? '')
  if (!t) throw new Error('Angabe fehlt: patch, minor, major oder eine Version x.y.z')
  const cur = [major, minor, patch]
  const newer = t.slice(1).map(Number).some((n, i, all) => n > cur[i] && all.slice(0, i).every((v, j) => v === cur[j]))
  if (!newer) throw new Error(`${bump} ist nicht neuer als ${current}`)
  return bump
}

/** „## Unveröffentlicht“ wird zu „## <version> (<datum>)“, darüber ein neuer leerer Abschnitt. notes: dessen Einträge. */
export function releaseChangelog(text, version, date) {
  const head = /^## Unveröffentlicht[ \t]*\n/m.exec(text)
  if (!head) throw new Error('CHANGELOG.md hat keinen Abschnitt „## Unveröffentlicht“')
  const start = head.index + head[0].length
  const next = text.slice(start).search(/^## /m)
  const end = next < 0 ? text.length : start + next
  const notes = text.slice(start, end).trim() || '- Keine Einträge.'
  return {
    notes,
    text: `${text.slice(0, head.index)}## Unveröffentlicht\n\n## ${version} (${date})\n\n${notes}\n${next < 0 ? '' : `\n${text.slice(end)}`}`,
  }
}

/** Alle Stellen, an denen die Version steht: [Beschreibung, Version]. */
export function versionsIn(root = ROOT) {
  const json = (f) => JSON.parse(readFileSync(join(root, f), 'utf8'))
  const lock = json('server/package-lock.json')
  return [
    ['server/package.json', json('server/package.json').version],
    ['server/package-lock.json', lock.version],
    ['server/package-lock.json (packages[""])', lock.packages?.['']?.version],
    ['module/module.json', json('module/module.json').version],
  ]
}

function main() {
  const args = process.argv.slice(2)
  const read = (f) => readFileSync(join(ROOT, f), 'utf8')
  const write = (f, text) => writeFileSync(join(ROOT, f), text)
  const json = (f, change) => {
    const data = JSON.parse(read(f))
    change(data)
    write(f, JSON.stringify(data, null, 2) + '\n')
  }

  const found = versionsIn()
  const current = found[0][1]
  const off = found.filter(([, v]) => v !== current)
  if (off.length) throw new Error(`Versionen passen nicht zu server/package.json (${current}): ${off.map(([f, v]) => `${f} = ${v}`).join(', ')}`)
  if (args[0] === '--check') {
    console.log(`Version ${current} überall gleich`)
    return
  }

  const notesFile = args.includes('--notes') ? args.splice(args.indexOf('--notes'), 2)[1] : null
  const version = nextVersion(current, args[0])
  // alles, was scheitern kann, vor dem ersten Schreiben
  const changelog = releaseChangelog(read('CHANGELOG.md'), version, new Date().toISOString().slice(0, 10))

  const set = (d) => (d.version = version)
  json('server/package.json', set)
  json('server/package-lock.json', (lock) => {
    lock.version = version
    if (lock.packages?.['']) lock.packages[''].version = version
  })
  json('module/module.json', set)
  write('CHANGELOG.md', changelog.text)
  if (notesFile) writeFileSync(notesFile, changelog.notes + '\n')

  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nprevious=${current}\n`)
  console.log(`${current} → ${version}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (e) {
    console.error(`release: ${e.message}`)
    process.exit(1)
  }
}
