#!/usr/bin/env node
// mcpost skills track 裝的計數器（MakeClass #1649）。`mcpost skills track on` 會把這支複製到
// ~/.makeclass/hooks/skill-usage.mjs，掛在 Claude Code／Codex 的 PostToolUse＋UserPromptSubmit。
//
// 只記：時間、Skill 名稱、tool／slash、專案資料夾名稱、session id。
// 不記：使用者打的內容、工具參數、輸出。名稱以外的字一律不寫進檔案。
// 任何錯誤都靜默結束（exit 0）：計數器壞了也不能擋到使用者的對話。
//
// ⚠️ 這支會被複製出去單獨執行，不能 import 套件裡的其他檔案。
import { appendFileSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, basename } from 'node:path'

const NAME = '[A-Za-z0-9][\\w.:-]{0,80}'
// 讀了哪個 SKILL.md（Codex 用 Skill 就是讀這個檔）；名稱取 skills/ 底下那一層
const SKILL_FILE = new RegExp(`skills/(${NAME})/SKILL\\.md`, 'g')
const LEADING = new RegExp(`^\\s*[/$](${NAME})`)

/** 從掛鉤收到的 JSON 找出用了哪些 Skill → [{ skill, source }]（純函式，測試用） */
export function skillsFromHook(input, agent) {
  if (!input || typeof input !== 'object') return []
  if (typeof input.prompt === 'string') {
    const m = LEADING.exec(input.prompt)
    return m ? [{ skill: m[1], source: 'slash' }] : []
  }
  // Claude Code：Skill 工具
  if (input.tool_name === 'Skill') {
    const s = input.tool_input?.skill
    return typeof s === 'string' && s.trim() ? [{ skill: s.trim().replace(/^\//, '').slice(0, 80), source: 'tool' }] : []
  }
  // 其他工具（Codex 的 shell／exec）：只看工具的輸入，不看輸出（cat 出來的內容可能提到別的 Skill）
  if (agent !== 'codex') return []
  const text = typeof input.tool_input === 'string' ? input.tool_input : JSON.stringify(input.tool_input ?? '')
  const out = new Set()
  for (const m of text.matchAll(SKILL_FILE)) out.add(m[1])
  return [...out].map((skill) => ({ skill, source: 'tool' }))
}

export function logFileFor(agent, home = homedir()) {
  return agent === 'codex' ? join(home, '.codex', 'skill-usage.jsonl') : join(home, '.claude', 'skill-usage.jsonl')
}

function main() {
  try {
    const i = process.argv.indexOf('--agent')
    const agent = i > 0 && process.argv[i + 1] === 'codex' ? 'codex' : 'claude-code'
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}')
    const found = skillsFromHook(input, agent)
    if (!found.length) return
    const base = {
      ts: new Date().toISOString(),
      agent,
      project: typeof input.cwd === 'string' ? basename(input.cwd) : null,
      session: typeof input.session_id === 'string' ? input.session_id : null,
    }
    const lines = found.map(({ skill, source }) => JSON.stringify({ ts: base.ts, skill, source, agent, project: base.project, session: base.session }))
    appendFileSync(logFileFor(agent), lines.join('\n') + '\n')
  } catch { /* 記錄失敗不影響對話 */ }
}

if (process.argv[1] && /skill-usage(-hook)?\.mjs$/.test(process.argv[1])) main()
