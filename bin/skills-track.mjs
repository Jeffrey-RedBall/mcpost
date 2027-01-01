// mcpost skills track／scan --with-usage（MakeClass #1649，SPEC §4.5）
//
// 計數器：在 Claude Code 的 ~/.claude/settings.json、Codex 的 ~/.codex/config.toml 各掛兩個掛鉤
// （PostToolUse＋UserPromptSubmit），每次用 Skill 就在本機記一行。次數只存在使用者電腦，
// `scan --with-usage` 才把「近 90 天用在幾個對話」上傳。
//
// 回推：剛開計數器沒有舊資料，就從對話紀錄找近 90 天的 Skill 呼叫，標「估計」。
// 對話紀錄可能好幾 GB，用 Buffer 找關鍵字、只解析命中的那幾行，不整份讀進來。
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { logFileFor } from './skill-usage-hook.mjs'

export const USAGE_DAYS = 90
const HOOK_SRC = join(dirname(fileURLToPath(import.meta.url)), 'skill-usage-hook.mjs')
export const hookDest = (home = homedir()) => join(home, '.makeclass', 'hooks', 'skill-usage.mjs')
const MARK = '.makeclass/hooks/skill-usage.mjs'

// ─────────────────────────────────────────────────────────────
// Claude Code：settings.json
// ─────────────────────────────────────────────────────────────
const claudeCommand = () => `node "$HOME/${MARK}" --agent claude-code 2>/dev/null || true`

const commandsOf = (settings, event) =>
  (settings?.hooks?.[event] || []).flatMap((g) => (g.hooks || []).map((h) => String(h.command || '')))

/** mcpost 裝的（ours）、使用者自己的記錄掛鉤（other，例如 ~/.claude/hooks/log-skill-usage.mjs） */
export function claudeTrackerState(settings) {
  const cmds = [...commandsOf(settings, 'PostToolUse'), ...commandsOf(settings, 'UserPromptSubmit')]
  return {
    ours: cmds.some((c) => c.includes(MARK)),
    other: cmds.some((c) => /skill-usage/.test(c) && !c.includes(MARK)),
  }
}

/** 回傳加好掛鉤的新物件（不改原物件）；已經有就原樣回傳 */
export function addClaudeHooks(settings) {
  const s = structuredClone(settings || {})
  if (claudeTrackerState(s).ours) return s
  s.hooks ||= {}
  const hook = { type: 'command', command: claudeCommand(), async: true }
  ;(s.hooks.PostToolUse ||= []).push({ matcher: 'Skill', hooks: [hook] })
  ;(s.hooks.UserPromptSubmit ||= []).push({ hooks: [{ ...hook }] })
  return s
}

/** 只拿掉 mcpost 加的那幾個；群組空了才刪群組，其他掛鉤原樣留著 */
export function removeClaudeHooks(settings) {
  const s = structuredClone(settings || {})
  for (const ev of ['PostToolUse', 'UserPromptSubmit']) {
    const groups = s.hooks?.[ev]
    if (!Array.isArray(groups)) continue
    s.hooks[ev] = groups
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !String(h.command || '').includes(MARK)) }))
      .filter((g) => g.hooks.length)
    if (!s.hooks[ev].length) delete s.hooks[ev]
  }
  if (s.hooks && !Object.keys(s.hooks).length) delete s.hooks
  return s
}

// ─────────────────────────────────────────────────────────────
// Codex：config.toml（不解析整份 TOML，只加／拿掉 mcpost 自己標記的那一段）
// ─────────────────────────────────────────────────────────────
const TOML_BEGIN = '# >>> mcpost skills track（MakeClass #1649）：記錄 Skill 用了幾次，只存在本機。用 mcpost skills track off 拿掉'
const TOML_END = '# <<< mcpost skills track'
const tomlStr = (s) => JSON.stringify(s) // TOML 基本字串跟 JSON 字串的跳脫相容

export function codexBlock(nodeBin, hookPath) {
  const cmd = tomlStr(`${nodeBin} ${hookPath} --agent codex`)
  const entry = (ev) => `[[hooks.${ev}]]\n[[hooks.${ev}.hooks]]\ntype = "command"\ncommand = ${cmd}\ntimeout = 5\n`
  return `${TOML_BEGIN}\n${entry('PostToolUse')}\n${entry('UserPromptSubmit')}${TOML_END}\n`
}

export const codexTrackerOn = (toml) => typeof toml === 'string' && toml.includes(TOML_BEGIN.slice(0, 24))

export function addCodexBlock(toml, block) {
  if (codexTrackerOn(toml)) return toml
  const base = (toml || '').replace(/\s*$/, '')
  return `${base}${base ? '\n\n' : ''}${block}`
}

export function removeCodexBlock(toml) {
  const lines = (toml || '').split('\n')
  const a = lines.findIndex((l) => l.startsWith(TOML_BEGIN.slice(0, 24)))
  if (a < 0) return toml
  const b = lines.findIndex((l, i) => i > a && l.startsWith(TOML_END))
  if (b < 0) return toml // 結尾標記被人刪了：不猜範圍，原樣不動
  const out = [...lines.slice(0, a), ...lines.slice(b + 1)].join('\n')
  // 加的時候前面多了一個空行，拿掉後收回成檔尾一個換行
  return out.replace(/\s*$/, '\n')
}

/** Codex 掛鉤直接執行、不一定經過 shell，node 要寫絕對路徑。fnm 的暫時路徑換成 aliases/default */
export function stableNodeBin(execPath = process.execPath, home = homedir()) {
  if (/fnm_multishells|\/fnm\//.test(execPath)) {
    const alias = join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', 'node')
    if (existsSync(alias)) return alias
  }
  return execPath
}

// ─────────────────────────────────────────────────────────────
// 檔案操作（on／off／status 用）
// ─────────────────────────────────────────────────────────────
export const claudeSettingsPath = (home = homedir()) => join(home, '.claude', 'settings.json')
export const codexConfigPath = (home = homedir()) => join(home, '.codex', 'config.toml')

export function readJson(p) {
  if (!existsSync(p)) return {}
  return JSON.parse(readFileSync(p, 'utf8')) // 解析失敗要丟出去：不可以把壞掉的檔當成空的覆蓋
}

/** 先備份再寫。回傳備份路徑 */
export function writeWithBackup(p, text) {
  let backup = null
  if (existsSync(p)) {
    // 同一秒內 on 又 off：不能讓後一份備份蓋掉前一份（那份才是原檔）
    const stem = `${p}.bak-mcpost-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`
    backup = stem
    for (let i = 2; existsSync(backup); i++) backup = `${stem}-${i}`
    copyFileSync(p, backup)
  }
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
  return backup
}

export function installHookFile(home = homedir()) {
  const dest = hookDest(home)
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(HOOK_SRC, dest)
  return dest
}

/** 紀錄檔幾筆、最早一筆 */
export function logStats(file) {
  if (!existsSync(file)) return { rows: 0, first: null, last: null }
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  let first = null, last = null
  for (const l of lines) {
    try { const { ts } = JSON.parse(l); if (ts) { if (!first || ts < first) first = ts; if (!last || ts > last) last = ts } } catch { /* 壞行略過 */ }
  }
  return { rows: lines.length, first, last }
}

// ─────────────────────────────────────────────────────────────
// 次數：計數器紀錄＋回推
// 一筆事件 = { agent, skill, ts(ms), session, estimated }
// 算法：近 90 天「用在幾個對話」——同一個對話裡打 /名稱 又叫一次工具只算一次。
// ─────────────────────────────────────────────────────────────
export function readLog(file, agent, sinceMs) {
  if (!existsSync(file)) return []
  const out = []
  for (const l of readFileSync(file, 'utf8').split('\n')) {
    if (!l) continue
    try {
      const r = JSON.parse(l)
      const ts = Date.parse(r.ts)
      if (!r.skill || !(ts >= sinceMs)) continue
      out.push({ agent: r.agent || agent, skill: String(r.skill), ts, session: r.session || null, estimated: false })
    } catch { /* 壞行略過 */ }
  }
  return out
}

/**
 * 在檔案裡找含任一個關鍵字的行，逐行回呼 onLine(buffer)。
 * 不用系統 grep（macOS 內建的掃 4.5 GB 要一分鐘）、也不整份轉成字串：每次讀 64 MB，
 * 用 Buffer.indexOf 找位置，只把命中的那一行交出去。
 */
const CHUNK = 64 * 1024 * 1024
export function scanLines(file, needles, onLine, chunkSize = CHUNK) {
  const pats = needles.map((n) => Buffer.from(n))
  let fd
  try { fd = openSync(file, 'r') } catch { return }
  try {
    let carry = Buffer.alloc(0)
    const chunk = Buffer.allocUnsafe(chunkSize)
    for (;;) {
      const n = readSync(fd, chunk, 0, chunkSize, null)
      const buf = carry.length ? Buffer.concat([carry, chunk.subarray(0, n)]) : chunk.subarray(0, n)
      const end = n ? buf.lastIndexOf(0x0a) + 1 : buf.length // 讀完了：最後一行沒有換行也要看
      let from = 0
      while (from < end) {
        let hit = -1
        for (const p of pats) { const i = buf.indexOf(p, from); if (i >= 0 && i < end && (hit < 0 || i < hit)) hit = i }
        if (hit < 0) break
        const s = buf.lastIndexOf(0x0a, hit) + 1
        let e = buf.indexOf(0x0a, hit); if (e < 0 || e > end) e = end
        onLine(buf.subarray(s, e))
        from = e + 1
      }
      if (!n) break
      carry = Buffer.from(buf.subarray(end)) // 複製一份：chunk 下一輪會被覆蓋
    }
  } finally { closeSync(fd) }
}

function recentJsonl(dir, sinceMs, out = []) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) recentJsonl(p, sinceMs, out)
    else if (e.name.endsWith('.jsonl')) { try { if (statSync(p).mtimeMs >= sinceMs) out.push(p) } catch { /* 剛被刪 */ } }
  }
  return out
}


const COMMAND_NAME = /<command-name>\/?([A-Za-z0-9][\w.:-]{0,80})<\/command-name>/

/** Claude Code 一行對話紀錄 → 事件（純函式，測試用） */
export function claudeEventsFromLine(o, fallbackSession) {
  const ts = Date.parse(o?.timestamp)
  if (!ts) return []
  const session = o.sessionId || fallbackSession
  const content = o.message?.content
  const out = []
  if (o.type === 'assistant' && Array.isArray(content)) {
    for (const c of content) {
      if (c?.type === 'tool_use' && c.name === 'Skill' && typeof c.input?.skill === 'string') out.push(c.input.skill.replace(/^\//, ''))
    }
  } else if (o.type === 'user') {
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n') : ''
    const m = COMMAND_NAME.exec(text)
    if (m) out.push(m[1])
  }
  return out.map((skill) => ({ agent: 'claude-code', skill, ts, session, estimated: true }))
}

const SKILL_FILE = /skills\/([A-Za-z0-9][\w.:-]{0,80})\/SKILL\.md/g
const CODEX_TOOL_TYPES = new Set(['function_call', 'custom_tool_call', 'local_shell_call'])

/** Codex 一行對話紀錄 → 事件：只看工具呼叫的輸入（別看 world_state，它列了所有裝著的 SKILL.md） */
export function codexEventsFromLine(o, fallbackSession) {
  const ts = Date.parse(o?.timestamp)
  if (!ts || o.type !== 'response_item') return []
  const p = o.payload || {}
  const names = new Set()
  if (CODEX_TOOL_TYPES.has(p.type)) {
    const text = [p.input, p.arguments, p.action ? JSON.stringify(p.action) : ''].filter((x) => typeof x === 'string').join('\n')
    for (const m of text.matchAll(SKILL_FILE)) names.add(m[1])
  } else if (p.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
    const first = p.content.find((c) => typeof c?.text === 'string')?.text || ''
    const m = /^\s*\$([A-Za-z0-9][\w.:-]{0,80})/.exec(first)
    if (m) names.add(m[1])
  }
  return [...names].map((skill) => ({ agent: 'codex', skill, ts, session: fallbackSession, estimated: true }))
}

export function backfillClaude(home, sinceMs) {
  const files = recentJsonl(join(home, '.claude', 'projects'), sinceMs)
  const out = []
  for (const f of files) {
    scanLines(f, ['"name":"Skill"', '<command-name>'], (line) => {
      try { out.push(...claudeEventsFromLine(JSON.parse(line.toString('utf8')), basename(f, '.jsonl'))) } catch { /* 不是完整 JSON */ }
    })
  }
  return out.filter((e) => e.ts >= sinceMs)
}

export function backfillCodex(home, sinceMs) {
  const files = [
    ...recentJsonl(join(home, '.codex', 'sessions'), sinceMs),
    ...recentJsonl(join(home, '.codex', 'archived_sessions'), sinceMs),
  ]
  const out = []
  const RESPONSE_ITEM = Buffer.from('"type":"response_item"')
  for (const f of files) {
    scanLines(f, ['SKILL.md', '"text":"$'], (line) => {
      // world_state 之類的行很大、又列了所有裝著的 SKILL.md：開頭不是 response_item 的不解析
      if (line.subarray(0, 200).indexOf(RESPONSE_ITEM) < 0) return
      try { out.push(...codexEventsFromLine(JSON.parse(line.toString('utf8')), basename(f, '.jsonl'))) } catch { /* 不是完整 JSON */ }
    })
  }
  return out.filter((e) => e.ts >= sinceMs)
}

/** 比對用的名稱：小寫；外掛的 plugin:skill 取冒號後面 */
export const usageKey = (name) => String(name).trim().toLowerCase().replace(/\s+/g, ' ')
const keysOf = (name) => {
  const k = usageKey(name)
  const i = k.lastIndexOf(':')
  return i > 0 ? [k, k.slice(i + 1)] : [k]
}

/**
 * 合併計數器紀錄與回推：回推只補「計數器開始之前」那段（各 Agent 分開算）。
 * trackerStart：各 Agent 計數器紀錄檔最早一筆（ms）；沒給就用這 90 天內最早一筆。
 * 回傳 { counts: Map<agent\0key, 對話數>, cutoff: { agent: 計數器從何時開始記 } }
 */
export function mergeUsage(tracked, estimated, trackerStart = {}) {
  const cutoff = { ...trackerStart }
  for (const e of tracked) cutoff[e.agent] = Math.min(cutoff[e.agent] ?? Infinity, e.ts)
  const events = [...tracked, ...estimated.filter((e) => !(e.ts >= (cutoff[e.agent] ?? Infinity)))]
  const sessions = new Map()
  for (const e of events) {
    const s = e.session || `${e.ts}`
    for (const k of keysOf(e.skill)) {
      const key = `${e.agent}\u0000${k}`
      if (!sessions.has(key)) sessions.set(key, new Set())
      sessions.get(key).add(s)
    }
  }
  const counts = new Map([...sessions].map(([k, v]) => [k, v.size]))
  return { counts, cutoff }
}

/** 有計數器或對話紀錄可以回推的 Agent；其他（other）量不到，不寫次數 */
export const MEASURED_AGENTS = new Set(['claude-code', 'codex'])

/**
 * 把次數寫進要上傳的清單（沒用過＝0），每一項帶 usesEstimated（makeclass#1655）：
 * 這個 Agent 的計數器在 90 天開始之前就在記＝整段都是真的記到的；否則前面那段是回推的＝估計。
 * 回傳 usageSource：有任何一項是估計就是 estimated（舊版網站只看這個，寧可多標估計）。
 */
export function applyUsage(items, merged, sinceMs) {
  let anyEstimated = false, anyTracked = false
  for (const it of items) {
    if (!MEASURED_AGENTS.has(it.agent)) { delete it.uses90d; delete it.usesEstimated; continue }
    const n = merged.counts.get(`${it.agent}\u0000${usageKey(it.name)}`)
    it.uses90d = n ?? 0
    it.usesEstimated = !(merged.cutoff[it.agent] <= sinceMs)
    if (it.usesEstimated) anyEstimated = true
    else anyTracked = true
  }
  if (anyEstimated) return 'estimated'
  return anyTracked ? 'tracked' : 'none'
}

/** scan --with-usage 用：讀計數器紀錄＋回推，回傳 { usageSource, merged, stats } */
export async function collectUsage(items, { home = homedir(), now = Date.now() } = {}) {
  const sinceMs = now - USAGE_DAYS * 86_400_000
  const agents = new Set(items.map((i) => i.agent))
  const tracked = [
    ...(agents.has('claude-code') ? readLog(logFileFor('claude-code', home), 'claude-code', sinceMs) : []),
    ...(agents.has('codex') ? readLog(logFileFor('codex', home), 'codex', sinceMs) : []),
  ]
  const estimated = [
    ...(agents.has('claude-code') ? await backfillClaude(home, sinceMs) : []),
    ...(agents.has('codex') ? await backfillCodex(home, sinceMs) : []),
  ]
  const trackerStart = {}
  for (const a of ['claude-code', 'codex']) {
    if (!agents.has(a)) continue
    const first = Date.parse(logStats(logFileFor(a, home)).first)
    if (Number.isFinite(first)) trackerStart[a] = first
  }
  const merged = mergeUsage(tracked, estimated, trackerStart)
  const usageSource = applyUsage(items, merged, sinceMs)
  return { usageSource, merged, stats: { tracked: tracked.length, estimated: estimated.length } }
}
