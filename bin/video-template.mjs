// mcpost video-template：下載 MakeClass Video 官方範本（給 Skill /mcvideo 用）
//
// 範本只有一份，放在 makeclass.me/mcvideo/<name>/：manifest.json 列出每個檔的大小與 sha256。
// 這裡逐檔下載、每個都驗過，全部對得上才把資料夾換上去；有一個不對就整份不收（不留半套）。
// 放在 ~/.makeclass/mcvideo/<name>@<版本>/，同版本已經下載過就直接用。
//
// 🚨 manifest 是網路上來的資料：路徑只准相對、不准 ..，免得把檔案寫到資料夾外面。
import { createHash } from 'node:crypto'
import { constants, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

export const SITE_BASE = process.env.MAKECLASS_SITE_BASE || 'https://makeclass.me'
export const DEFAULT_NAME = 'mcvideo-v1'
export const DEFAULT_DIR = join(homedir(), '.makeclass', 'mcvideo')
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_FILES = 200

const fail = (msg, hint) => Object.assign(new Error(msg), { hint })

/** manifest 形狀與每個路徑都檢查；不合格丟錯 */
export function checkManifest(m, name) {
  if (!m || typeof m !== 'object') throw fail('範本清單（manifest）格式不對')
  if (m.name !== name) throw fail(`範本清單的名稱是「${m.name}」，不是 ${name}`)
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) throw fail(`範本版本格式不對：${m.version}`)
  if (!Array.isArray(m.files) || !m.files.length || m.files.length > MAX_FILES) throw fail('範本清單沒有檔案，或檔案太多')
  for (const f of m.files) {
    if (typeof f?.path !== 'string' || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(f.path) || f.path.split('/').some((s) => s === '..' || s === '.')) {
      throw fail(`範本清單裡有不安全的路徑：${f?.path}`)
    }
    if (!Number.isInteger(f.bytes) || f.bytes < 0 || f.bytes > MAX_FILE_BYTES) throw fail(`檔案大小不對：${f.path}`)
    if (typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) throw fail(`檔案檢查碼不對：${f.path}`)
  }
  if (!m.files.some((f) => f.path === 'build.mjs')) throw fail('範本清單裡沒有 build.mjs')
  return m
}

/** 先找同一個資料夾，再找同名其他版本裡已下載的 fonts/ */
function findFonts(root, name, dest) {
  const own = join(dest, 'fonts')
  if (existsSync(own)) return own
  let dirs = []
  try { dirs = readdirSync(root).filter((d) => d.startsWith(`${name}@`) && !d.includes('.part-')).sort().reverse() } catch { return null }
  for (const d of dirs) {
    const f = join(root, d, 'fonts')
    if (existsSync(f)) return f
  }
  return null
}

async function getBytes(fetchImpl, url) {
  let r
  try { r = await fetchImpl(url) } catch (e) { throw fail(`連不上 ${url}：${e.message}`, '檢查網路，或稍後再試') }
  if (!r.ok) throw fail(`下載失敗（HTTP ${r.status}）：${url}`)
  return Buffer.from(await r.arrayBuffer())
}

/**
 * 下載並驗證。回傳 { dir, version, id, cached, files }。
 * opts: { name, base, root, force, fetchImpl, log }
 */
export async function fetchVideoTemplate(opts = {}) {
  const name = opts.name || DEFAULT_NAME
  if (!/^[a-z0-9-]+$/.test(name)) throw fail(`範本名稱不對：${name}`)
  const base = (opts.base || SITE_BASE).replace(/\/+$/, '')
  const root = opts.root || DEFAULT_DIR
  const fetchImpl = opts.fetchImpl || fetch
  const log = opts.log || (() => {})

  const url = `${base}/mcvideo/${name}`
  const raw = await getBytes(fetchImpl, `${url}/manifest.json`)
  let m
  try { m = JSON.parse(raw.toString('utf8')) } catch { throw fail('範本清單不是 JSON', `確認 ${url}/manifest.json 打得開`) }
  checkManifest(m, name)

  const id = `${name}@${m.version}`
  const dest = join(root, id)
  const stamp = join(dest, '.manifest.json')
  if (!opts.force && existsSync(stamp)) {
    try {
      if (readFileSync(stamp, 'utf8') === JSON.stringify(m)) return { dir: dest, version: m.version, id, cached: true, files: m.files.length }
    } catch (e) { log(`讀不到舊的下載紀錄，重新下載（${e.message}）`) }
  }

  const tmp = `${dest}.part-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  try {
    for (const f of m.files) {
      const to = resolve(tmp, f.path)
      if (!to.startsWith(resolve(tmp) + sep)) throw fail(`範本清單裡有不安全的路徑：${f.path}`)
      const buf = await getBytes(fetchImpl, `${url}/${f.path}`)
      if (buf.length !== f.bytes) throw fail(`${f.path} 大小對不上（應該 ${f.bytes}，拿到 ${buf.length}）`, '可能剛好在更新範本，等一下再跑一次')
      if (createHash('sha256').update(buf).digest('hex') !== f.sha256) throw fail(`${f.path} 檢查碼對不上，整份不收`, '可能剛好在更新範本，等一下再跑一次；一直這樣就回報 MakeClass')
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, buf)
      log(`  ✓ ${f.path}`)
    }
    writeFileSync(join(tmp, '.manifest.json'), JSON.stringify(m))
    // fonts/ 是 setup.mjs 下載的思源字型（58 MB）：同版重下或換新版都帶過來，不用重下
    const oldFonts = findFonts(root, name, dest)
    if (oldFonts) {
      cpSync(oldFonts, join(tmp, 'fonts'), { recursive: true, mode: constants.COPYFILE_FICLONE })
      log(`  ✓ 字型沿用 ${oldFonts}`)
    }
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(dirname(dest), { recursive: true })
    renameSync(tmp, dest)
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  }
  return { dir: dest, version: m.version, id, cached: false, files: m.files.length }
}
