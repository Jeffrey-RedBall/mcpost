// 正文裡的本機影片：送出前就擋下，請作者改貼影片網址。跑法：npm test
//
// 為什麼要測：站上文章影片只用網址播放（不上傳影片檔，2026-11-26 拍板）。
// 以前 `![](./clip.mp4)` 會原封不動送上去，站上留下點不開的本機路徑。
// 這裡守兩件事：認得出來（不誤擋網址、不漏連結語法），以及三條指令都在「建草稿之前」就停。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { findLocalVideos } from '../bin/images.mjs'

test('圖片語法與連結語法的本機影片都抓得到', () => {
  const md = '![九人原片走位分析](./影片01.mp4)\n\n[看示範](clips/demo.MOV "說明")\n\n![](a.webm)'
  assert.deepEqual(findLocalVideos(md), ['./影片01.mp4', 'clips/demo.MOV', 'a.webm'])
})

test('影片網址、圖片、一般連結都不擋', () => {
  const md = [
    '![x](https://cdn.test/a.mp4)',
    '[y](//e.com/b.mov)',
    'https://youtu.be/abc',
    '![圖](./img/a.png)',
    '[文件](./notes.pdf)',
  ].join('\n')
  assert.deepEqual(findLocalVideos(md), [])
})

test('同一支影片只列一次；網址編碼的中文檔名也認得', () => {
  const md = '![](./a.mp4)\n![](./a.mp4)\n![](./%E5%BD%B1%E7%89%87.mp4?t=3)'
  assert.deepEqual(findLocalVideos(md), ['./a.mp4', './%E5%BD%B1%E7%89%87.mp4?t=3'])
})

// ── 三條指令：建草稿之前就停（假 API 記下請求，必須一個都沒有）──
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin')

function fakeApi() {
  const calls = []
  const server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: true, pushId: 'cmtest', data: [] }))
  })
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({
    base: `http://127.0.0.1:${server.address().port}/api`, calls, close: () => server.close(),
  })))
}

function run(bin, args, env) {
  return new Promise((ok) => {
    execFile(process.execPath, [join(BIN, bin), ...args], {
      env: { ...process.env, MCPOST_NO_MAIN: '', MCPOST_NO_UPDATE_CHECK: '1', MAKECLASS_TOKEN: 'mck_test', HOME: tmpdir(), ...env },
    }, (err, stdout, stderr) => ok({ code: err ? err.code : 0, out: stdout + stderr }))
  })
}

function file(md) {
  const dir = mkdtempSync(join(tmpdir(), 'mcpost-vid-'))
  const f = join(dir, 'doc.md')
  writeFileSync(f, md)
  return f
}

const BODY = '前言\n\n![九人原片走位分析](./影片01.mp4)\n\n結語\n'

for (const [name, bin, args] of [
  ['post', 'mcpost.mjs', (f) => ['post', '--title', '測試', '--body', f]],
  ['devlog', 'mcpost.mjs', (f) => ['devlog', f, '--yes']],
  ['mcslide', 'mcslide.mjs', (f) => [f]],
]) {
  test(`${name}：正文有本機影片就停下、不送任何請求，提示改貼 YouTube`, async () => {
    const api = await fakeApi()
    const md = name === 'devlog'
      ? `---\nmakeclass: devlog/v1\ntitle: 測試\ncategory: vibecoding\nquestion: 放影片\nsource:\n  agent: claude-code\n---\n\n${BODY}`
      : name === 'mcslide' ? `---\ntitle: 測試\n---\n\n## 第一頁\n\n${BODY}` : BODY
    const r = await run(bin, args(file(md)), { MAKECLASS_API_BASE: api.base })
    api.close()
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /本機影片/)
    assert.match(r.out, /\.\/影片01\.mp4/)
    assert.match(r.out, /YouTube/)
    assert.deepEqual(api.calls.filter((c) => !c.includes('/channels')), [], '建草稿之前就要停')
  })
}
