// node --test tools/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextVersion, releaseChangelog, versionsIn } from './release.mjs'

test('nextVersion: patch, minor, major und feste Version', () => {
  assert.equal(nextVersion('1.0.5', 'patch'), '1.0.6')
  assert.equal(nextVersion('1.0.5', 'minor'), '1.1.0')
  assert.equal(nextVersion('1.9.5', 'major'), '2.0.0')
  assert.equal(nextVersion('1.0.5', '1.2.0'), '1.2.0')
  assert.throws(() => nextVersion('1.0.5', '1.0.5'), /nicht neuer/)
  assert.throws(() => nextVersion('1.0.5', '1.0.4'), /nicht neuer/)
  assert.throws(() => nextVersion('1.0.5', '0.9.9'), /nicht neuer/)
  assert.throws(() => nextVersion('1.0.5', undefined), /Angabe fehlt/)
})

test('releaseChangelog: Unveröffentlicht wird zur Version, darüber ein leerer Abschnitt', () => {
  const before = '# Änderungen\n\n## Unveröffentlicht\n\n- Neu A\n- Neu B\n\n## 1.0.0 (2026-11-03)\n\n- Alt\n'
  const r = releaseChangelog(before, '1.0.6', '2026-11-13')
  assert.equal(r.notes, '- Neu A\n- Neu B')
  assert.equal(r.text, '# Änderungen\n\n## Unveröffentlicht\n\n## 1.0.6 (2026-11-13)\n\n- Neu A\n- Neu B\n\n## 1.0.0 (2026-11-03)\n\n- Alt\n')
  // gleich nochmal: ein leerer Abschnitt ergibt trotzdem einen Eintrag
  const again = releaseChangelog(r.text, '1.0.7', '2026-11-14')
  assert.equal(again.notes, '- Keine Einträge.')
  assert.ok(again.text.includes('## Unveröffentlicht\n\n## 1.0.7 (2026-11-14)\n\n- Keine Einträge.\n\n## 1.0.6 (2026-11-13)\n'))
  assert.throws(() => releaseChangelog('# Änderungen\n', '1.0.0', 'x'), /Unveröffentlicht/)
})

test('Server, Lockfile und Foundry-Modul tragen dieselbe Version', () => {
  const found = versionsIn()
  const [, version] = found[0]
  assert.match(version, /^\d+\.\d+\.\d+$/)
  for (const [file, v] of found) assert.equal(v, version, file)
})
