// mcpost video-template：下載 MakeClass Video 官方範本。跑法：npm test
//
// 守的事：每個檔都驗 sha256、有一個不對整份不收（不留半套）、manifest 的路徑不能跳出資料夾、
// 同版本不重下、換版時字型沿用。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkManifest, fetchVideoTemplate } from '../bin/video-template.mjs'

const sha = (s) => createHash('sha256').update(s).digest('hex')
function site({ version = '1.0.0', files = { 'build.mjs': 'console.log(1)', 'assets/bgm/a.mp3': 'MP3' }, tamper = null } = {}) {
  const manifest = { name: 'mcvideo-v1', version, id: `mcvideo-v1@${version}`, files: Object.entries(files).map(([path, c]) => ({ path, bytes: Buffer.byteLength(c), sha256: sha(c) })) }
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(url)
    const rel = url.replace('https://site.test/mcvideo/mcvideo-v1/', '')
    const body = rel === 'manifest.json' ? JSON.stringify(manifest) : rel === tamper ? 'XXX' : files[rel]
    if (body == null) return { ok: false, status: 404 }
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer }
  }
  return { manifest, fetchImpl, calls }
}

test('下載：每個檔放到 <name>@<版本>/、內容對；同版本第二次直接用快取', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcv-'))
  const s = site()
  const r = await fetchVideoTemplate({ base: 'https://site.test', root, fetchImpl: s.fetchImpl })
  assert.equal(r.dir, join(root, 'mcvideo-v1@1.0.0'))
  assert.equal(r.cached, false)
  assert.equal(readFileSync(join(r.dir, 'assets/bgm/a.mp3'), 'utf8'), 'MP3')
  const n = s.calls.length
  const r2 = await fetchVideoTemplate({ base: 'https://site.test', root, fetchImpl: s.fetchImpl })
  assert.equal(r2.cached, true)
  assert.equal(s.calls.length, n + 1, '快取命中只抓 manifest')
})

test('有一個檔檢查碼不對：整份不收、不留半套', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcv-'))
  const s = site({ tamper: 'assets/bgm/a.mp3' })
  await assert.rejects(fetchVideoTemplate({ base: 'https://site.test', root, fetchImpl: s.fetchImpl }), /大小對不上|檢查碼對不上/)
  assert.deepEqual(readdirSync(root), [])
})

test('manifest 的路徑不能跳出資料夾、名稱要對、要有 build.mjs', () => {
  const ok = { name: 'mcvideo-v1', version: '1.0.0', files: [{ path: 'build.mjs', bytes: 1, sha256: 'a'.repeat(64) }] }
  assert.doesNotThrow(() => checkManifest(ok, 'mcvideo-v1'))
  for (const p of ['../evil.mjs', '/etc/passwd', 'a/../../b', 'a\\b', './x', '']) {
    assert.throws(() => checkManifest({ ...ok, files: [...ok.files, { path: p, bytes: 1, sha256: 'a'.repeat(64) }] }, 'mcvideo-v1'), /不安全/, p)
  }
  assert.throws(() => checkManifest({ ...ok, name: 'other' }, 'mcvideo-v1'), /名稱/)
  assert.throws(() => checkManifest({ ...ok, files: [{ path: 'x.mjs', bytes: 1, sha256: 'a'.repeat(64) }] }, 'mcvideo-v1'), /build\.mjs/)
})

test('換新版：已下載的字型帶過來，不用重下 58 MB', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcv-'))
  const r1 = await fetchVideoTemplate({ base: 'https://site.test', root, fetchImpl: site().fetchImpl })
  mkdirSync(join(r1.dir, 'fonts'))
  writeFileSync(join(r1.dir, 'fonts', 'NotoSerifCJKtc-Bold.otf'), 'FONT')
  const r2 = await fetchVideoTemplate({ base: 'https://site.test', root, fetchImpl: site({ version: '1.1.0' }).fetchImpl })
  assert.equal(readFileSync(join(r2.dir, 'fonts', 'NotoSerifCJKtc-Bold.otf'), 'utf8'), 'FONT')
  assert.ok(existsSync(join(r1.dir, 'fonts')), '舊版的字型不動')
})
