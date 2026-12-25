// mcpost skills scan：盤點這台電腦裡 Claude Code／Codex 裝了哪些 Skill，確認後上傳到 MakeClass「我的 Skill」。
//
// 規格：MakeClass repo docs/makeclass-skill-hub-spec-v0.md §4（#1475）。
//
// 🚨 只上傳名稱、描述、來源、位置種類、repo、SKILL.md 的 sha256。
//    不上傳 SKILL.md 全文、參考檔、完整路徑、使用者名稱。
//    專案資料夾預設不掃（路徑可能帶客戶名），加 --project 才掃，而且只留資料夾名稱。
//    描述先跑機密掃描（有疑似金鑰的整段不送）＋客戶名遮罩。
//
// 這支只放純函式與讀檔；印東西、問 y/N、送出在 mcpost.mjs 的 cmdSkills。

import { readdirSync, readFileSync, existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join, dirname, basename, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { scanSecrets, maskClients } from './guard.mjs'

export const DESC_MAX = 1000

/** SKILL.md 開頭的 frontmatter（只要 name、description；支援多行 > | 寫法） */
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text || ''))
  const out = {}
  if (!m) return out
  let key = null
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line)
    if (kv) { key = kv[1]; out[key] = kv[2].replace(/^["'>|][-+]?\s*|["']$/g, '').trim() }
    else if (key && /^\s+/.test(line)) out[key] = (out[key] + ' ' + line.trim()).trim()
  }
  return out
}

/** git remote 網址 → GitHub owner/repo；不是 GitHub 回 null */
export function parseGithubRemote(url) {
  const m = /github\.com[:/]+([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url || '').trim())
  return m ? `${m[1]}/${m[2]}` : null
}

/** package.json 的 repository 欄位 → owner/repo */
export function repoFromPackage(pkg) {
  const r = pkg?.repository
  const url = typeof r === 'string' ? r : r?.url
  if (!url) return null
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(url)) return url
  return parseGithubRemote(url.replace(/^git\+/, ''))
}

/** 外掛資料夾名稱 `design~g2` → { name:'design', gen:2 } */
export function pluginDirName(dir) {
  const m = /^(.+?)~g(\d+)$/.exec(dir)
  return m ? { name: m[1], gen: Number(m[2]) } : { name: dir, gen: 0 }
}

/**
 * §4.3「自己開發」判定，照順序第一條中的就是；不確定的不猜。
 * 例外：捷徑指到 npm 套件，而套件 package.json 寫的 GitHub owner＝使用者 → 自己開發
 * （自己發的套件，例如 mcpost 的 /mc 指令）。package.json 的 repository 是發布者自己寫的、
 * 沒有驗證，所以只影響分類標籤，網站上可以改。
 * @param {{ isLink:boolean, real:string, inNodeModules:boolean, inPlugins:boolean, gitOwner:string|null, pkgOwner?:string|null, githubUser:string|null }} f
 */
export function decideOrigin(f) {
  const me = f.githubUser ? f.githubUser.toLowerCase() : null
  const owner = f.gitOwner ? f.gitOwner.toLowerCase() : null
  const pkgOwner = f.pkgOwner ? f.pkgOwner.toLowerCase() : null
  if (f.inNodeModules && pkgOwner && me && pkgOwner === me) return 'self'
  if (f.isLink && (f.inNodeModules || f.inPlugins)) return 'external'
  if (owner && me && owner === me) return 'self'
  if (f.isLink && owner && me && owner !== me) return 'external'
  return 'unknown'
}

/** 拿掉家目錄（防第二道：後端也會做） */
export function tilde(p, home = homedir()) {
  return p && p.startsWith(home) ? '~' + p.slice(home.length) : p
}

/** 描述：截長度、機密掃描（中了整段不送）、客戶名遮罩 */
export function cleanDescription(desc, home = homedir()) {
  let d = String(desc || '').replace(/\s+/g, ' ').trim()
  // 描述裡寫了完整路徑也要拿掉使用者名稱
  d = d.split(home).join('~').replace(/\/(Users|home)\/[^/\s]+/g, '~')
  if (!d) return { text: null, secret: false, masked: [] }
  if (scanSecrets(d).length) return { text: null, secret: true, masked: [] }
  const r = maskClients(d)
  d = r.text
  if (d.length > DESC_MAX) d = d.slice(0, DESC_MAX)
  return { text: d, secret: false, masked: r.masked }
}

export function defaultDevice() {
  return (hostname() || 'my-computer').split('.')[0].slice(0, 60)
}

// ── 讀檔 ───────────────────────────────────────────────────────────────

const listDirs = (dir) => {
  try { return readdirSync(dir).filter((n) => !n.startsWith('.')) } catch { return [] }
}

function gitInfo(dir) {
  const run = (args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 5000 })
  const top = run(['rev-parse', '--show-toplevel'])
  if (top.status !== 0) return null
  const url = run(['remote', 'get-url', 'origin'])
  const repo = url.status === 0 ? parseGithubRemote(url.stdout) : null
  return { repo, owner: repo ? repo.split('/')[0] : null }
}

function npmPackageOf(real) {
  // 往上找到 node_modules/<套件>（含 @scope）那層的 package.json
  const parts = real.split(sep)
  const i = parts.lastIndexOf('node_modules')
  if (i < 0) return null
  const n = parts[i + 1]?.startsWith('@') ? 3 : 2
  const pkgDir = parts.slice(0, i + n).join(sep)
  try { return JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) } catch { return null }
}

function readSkill(dir, file = join(dir, 'SKILL.md')) {
  let text
  try { text = readFileSync(file, 'utf8') } catch { return null }
  const fm = parseFrontmatter(text)
  return { fm, hash: createHash('sha256').update(text).digest('hex') }
}

/**
 * 掃一遍，回 { items, notes }。
 * opts：home、cwd、project（掃目前資料夾）、githubUser
 */
export function collectSkills({ home = homedir(), cwd = process.cwd(), project = false, githubUser = null } = {}) {
  const items = []
  const notes = { secretDropped: [], masked: new Set(), skipped: [] }
  const pluginsRoot = join(home, '.claude', 'plugins')

  const push = (base, { name, description, hash }) => {
    const d = cleanDescription(description)
    if (d.secret) notes.secretDropped.push(name)
    d.masked.forEach((m) => notes.masked.add(m))
    items.push({ ...base, name, description: d.text, contentHash: hash || null })
  }

  // 1. 個人 Skill：~/.claude/skills（synced 另外算）、~/.codex/skills
  const personal = [
    { agent: 'claude-code', dir: join(home, '.claude', 'skills'), skip: ['synced'] },
    { agent: 'codex', dir: join(home, '.codex', 'skills'), skip: [] },
  ]
  for (const { agent, dir, skip } of personal) {
    for (const n of listDirs(dir)) {
      if (skip.includes(n)) continue
      const p = join(dir, n)
      const s = readSkill(p)
      if (!s) continue
      let isLink = false, real = p
      try { isLink = lstatSync(p).isSymbolicLink(); real = realpathSync(p) } catch { notes.skipped.push(n); continue }
      const inNodeModules = real.split(sep).includes('node_modules')
      const inPlugins = real.startsWith(pluginsRoot + sep)
      const git = inNodeModules ? null : gitInfo(statSync(real).isDirectory() ? real : dirname(real))
      const pkg = inNodeModules ? npmPackageOf(real) : null
      const pkgRepo = pkg ? repoFromPackage(pkg) : null
      const origin = decideOrigin({ isLink, real, inNodeModules, inPlugins, gitOwner: git?.owner || null, pkgOwner: pkgRepo ? pkgRepo.split('/')[0] : null, githubUser })
      let locationLabel = tilde(dir, home)
      if (inNodeModules && pkg?.name) locationLabel = `npm:${pkg.name}`
      else if (inPlugins) locationLabel = 'plugin'
      else if (isLink) locationLabel = git?.repo ? `repo:${git.repo}` : '捷徑'
      push({
        agent, scope: 'personal', origin, locationLabel,
        repo: pkgRepo || git?.repo || null,
      }, { name: s.fm.name || n, description: s.fm.description, hash: s.hash })
    }
  }

  // 2. Codex 內建（~/.codex/skills/.system）
  const codexSys = join(home, '.codex', 'skills', '.system')
  for (const n of listDirs(codexSys)) {
    const s = readSkill(join(codexSys, n))
    if (s) push({ agent: 'codex', scope: 'builtin', origin: 'external', locationLabel: 'codex:內建', repo: null },
      { name: s.fm.name || n, description: s.fm.description, hash: s.hash })
  }

  // 3. claude.ai 同步的 Skill（~/.claude/skills/synced/<帳號>/<skill>）
  const syncedSkills = join(home, '.claude', 'skills', 'synced')
  for (const acct of listDirs(syncedSkills)) {
    for (const n of listDirs(join(syncedSkills, acct))) {
      const s = readSkill(join(syncedSkills, acct, n))
      if (s) push({ agent: 'claude-code', scope: 'plugin', origin: 'external', locationLabel: 'claude.ai 同步', repo: null },
        { name: s.fm.name || n, description: s.fm.description, hash: s.hash })
    }
  }

  // 4. 外掛：claude.ai 同步的外掛（~/.claude/plugins/synced/<帳號>/<外掛>[~gN]/skills/*）＋本機安裝的（installed_plugins.json）
  //    外掛商店快取 marketplaces/ 只是快取，不算已安裝
  const pluginDirs = new Map() // 外掛名稱 → { gen, dir }
  const syncedPlugins = join(pluginsRoot, 'synced')
  for (const acct of listDirs(syncedPlugins)) {
    for (const d of listDirs(join(syncedPlugins, acct))) {
      const full = join(syncedPlugins, acct, d)
      try { if (!statSync(full).isDirectory()) continue } catch { continue }
      const { name, gen } = pluginDirName(d)
      const prev = pluginDirs.get(name)
      if (!prev || gen > prev.gen) pluginDirs.set(name, { gen, dir: full })
    }
  }
  try {
    const inst = JSON.parse(readFileSync(join(pluginsRoot, 'installed_plugins.json'), 'utf8'))
    for (const [key, entries] of Object.entries(inst.plugins || {})) {
      const e = [].concat(entries)[0]
      const name = key.split('@')[0]
      if (e?.installPath && existsSync(e.installPath) && !pluginDirs.has(name)) pluginDirs.set(name, { gen: 0, dir: e.installPath })
    }
  } catch { /* 沒有這個檔＝沒裝本機外掛 */ }
  for (const [plugin, { dir }] of pluginDirs) {
    const skillsDir = join(dir, 'skills')
    for (const n of listDirs(skillsDir)) {
      const s = readSkill(join(skillsDir, n))
      if (s) push({ agent: 'claude-code', scope: 'plugin', origin: 'external', locationLabel: `plugin:${plugin}`, repo: null },
        { name: `${plugin}:${s.fm.name || n}`, description: s.fm.description, hash: s.hash })
    }
  }

  // 5. 專案（--project 才掃）：只留資料夾名稱
  if (project) {
    const dir = join(cwd, '.claude', 'skills')
    for (const n of listDirs(dir)) {
      const s = readSkill(join(dir, n))
      if (s) push({ agent: 'claude-code', scope: 'project', origin: 'unknown', locationLabel: `專案:${basename(cwd)}`, repo: null },
        { name: s.fm.name || n, description: s.fm.description, hash: s.hash })
    }
  }

  // 同一個 Agent 同名只留第一筆（後端也會擋）
  const seen = new Set()
  const unique = items.filter((it) => {
    const k = `${it.agent}\u0000${it.name.trim().toLowerCase()}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { items: unique, notes: { ...notes, masked: [...notes.masked] } }
}

/** Claude Code 計數器開著沒（settings.json 裡有記 Skill 使用次數的掛鉤） */
export function trackerOn(home = homedir()) {
  try { return /skill-usage|skills\s+hook/.test(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')) } catch { return false }
}

export const SCOPE_LABEL = { personal: '個人', plugin: '外掛', builtin: '內建', project: '專案' }
export const ORIGIN_LABEL = { self: '自己開發', external: '外掛／別人的', unknown: '不確定' }
