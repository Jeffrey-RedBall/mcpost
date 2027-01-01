// mcpost skills track／scan --with-usage（MakeClass #1649）
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skillsFromHook } from '../bin/skill-usage-hook.mjs'
import {
  claudeTrackerState, addClaudeHooks, removeClaudeHooks, codexBlock, codexTrackerOn, addCodexBlock, removeCodexBlock,
  stableNodeBin, scanLines, writeWithBackup, claudeEventsFromLine, codexEventsFromLine, mergeUsage, applyUsage, collectUsage,
} from '../bin/skills-track.mjs'
import { unknownFlags, KNOWN } from '../bin/flags.mjs'

test('skillsFromHook：Claude 的 Skill 工具、開頭 /名稱；只取名稱', () => {
  assert.deepEqual(skillsFromHook({ hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'design:ux-copy', args: '機密' } }, 'claude-code'),
    [{ skill: 'design:ux-copy', source: 'tool' }])
  assert.deepEqual(skillsFromHook({ prompt: '  /mcpost 寫一篇 sk-xxx' }, 'claude-code'), [{ skill: 'mcpost', source: 'slash' }])
  assert.deepEqual(skillsFromHook({ prompt: '幫我跑 /mcpost' }, 'claude-code'), []) // 不在開頭不算
  assert.deepEqual(skillsFromHook({ tool_name: 'Bash', tool_input: { command: 'cat ~/.claude/skills/a/SKILL.md' } }, 'claude-code'), [])
})

test('skillsFromHook：Codex 讀 SKILL.md 算一次、同一次呼叫讀兩次只算一次、不看輸出', () => {
  const input = { hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: 'exec_command({cmd:`cat ~/.codex/skills/mcvideo/SKILL.md; head ~/.codex/skills/mcvideo/SKILL.md`})',
    tool_response: 'see ~/.codex/skills/other/SKILL.md' }
  assert.deepEqual(skillsFromHook(input, 'codex'), [{ skill: 'mcvideo', source: 'tool' }])
  assert.deepEqual(skillsFromHook({ prompt: '$lifow-handoff 交給 grok' }, 'codex'), [{ skill: 'lifow-handoff', source: 'slash' }])
  assert.deepEqual(skillsFromHook(null, 'codex'), [])
})

test('Claude settings：加了再拿掉回到原樣；其他掛鉤不動；不重複加', () => {
  const orig = { model: 'x', hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'lint' }] }], Stop: [{ hooks: [{ type: 'command', command: 'a' }] }] } }
  const on = addClaudeHooks(orig)
  assert.equal(claudeTrackerState(on).ours, true)
  assert.equal(on.hooks.PostToolUse.length, 2)
  assert.equal(on.hooks.UserPromptSubmit.length, 1)
  assert.deepEqual(addClaudeHooks(on), on)
  assert.deepEqual(removeClaudeHooks(on), orig)
  assert.equal(claudeTrackerState(orig).ours, false, '原物件沒被改')
  assert.deepEqual(removeClaudeHooks(addClaudeHooks({})), {})
})

test('Claude settings：使用者自己的 log-skill-usage 算 other，off 不會拿掉', () => {
  const mine = { hooks: { PostToolUse: [{ matcher: 'Skill', hooks: [{ type: 'command', command: 'node "$HOME/.claude/hooks/log-skill-usage.mjs"' }] }] } }
  assert.deepEqual(claudeTrackerState(mine), { ours: false, other: true })
  assert.deepEqual(removeClaudeHooks(mine), mine)
})

test('Codex config.toml：加了再拿掉回到原樣；沒有結尾標記就不動', () => {
  const orig = 'model = "x"\n\n[[hooks.UserPromptSubmit]]\n[[hooks.UserPromptSubmit.hooks]]\ntype = "command"\ncommand = "a"\n'
  const block = codexBlock('/opt/node', '/Users/me/.makeclass/hooks/skill-usage.mjs')
  assert.match(block, /command = "\/opt\/node \/Users\/me\/\.makeclass\/hooks\/skill-usage\.mjs --agent codex"/)
  const on = addCodexBlock(orig, block)
  assert.equal(codexTrackerOn(on), true)
  assert.equal(addCodexBlock(on, block), on)
  assert.equal(removeCodexBlock(on), orig)
  assert.equal(removeCodexBlock(addCodexBlock('', block)), '\n')
  const broken = on.replace(/# <<< mcpost skills track\n/, '')
  assert.equal(removeCodexBlock(broken), broken)
})

test('stableNodeBin：fnm 暫時路徑換成 aliases/default；找不到就用原本的', () => {
  const home = mkdtempSync(join(tmpdir(), 'trk-'))
  const tmp = '/x/fnm_multishells/123/bin/node'
  assert.equal(stableNodeBin(tmp, home), tmp)
  mkdirSync(join(home, '.local/share/fnm/aliases/default/bin'), { recursive: true })
  writeFileSync(join(home, '.local/share/fnm/aliases/default/bin/node'), '')
  assert.equal(stableNodeBin(tmp, home), join(home, '.local/share/fnm/aliases/default/bin/node'))
  assert.equal(stableNodeBin('/usr/local/bin/node', home), '/usr/local/bin/node')
})

test('scanLines：命中的行跨過分段邊界也完整；最後一行沒換行也算', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trk-'))
  const f = join(dir, 'a.jsonl')
  const lines = ['{"x":1}', `{"pad":"${'z'.repeat(50)}","hit":"NEEDLE-1"}`, '{"y":2}', '{"hit":"NEEDLE-2","b":"NEEDLE-2"}', '{"last":"NEEDLE-3"}']
  writeFileSync(f, lines.join('\n'))
  for (const size of [7, 16, 64, 1 << 20]) {
    const got = []
    scanLines(f, ['NEEDLE'], (b) => got.push(b.toString()), size)
    assert.deepEqual(got, [lines[1], lines[3], lines[4]], `chunk ${size}`)
  }
})

test('claudeEventsFromLine：Skill 工具與 <command-name>；助手文字裡提到的不算', () => {
  const ts = '2026-12-30T00:00:00Z'
  assert.deepEqual(claudeEventsFromLine({ type: 'assistant', timestamp: ts, sessionId: 's', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'wrap-up' } }] } }, 'f').map((e) => e.skill), ['wrap-up'])
  assert.deepEqual(claudeEventsFromLine({ type: 'user', timestamp: ts, message: { content: '<command-name>/mcpost</command-name>' } }, 'f')[0], { agent: 'claude-code', skill: 'mcpost', ts: Date.parse(ts), session: 'f', estimated: true })
  assert.deepEqual(claudeEventsFromLine({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'text', text: '<command-name>/x</command-name>' }] } }, 'f'), [])
})

test('codexEventsFromLine：只看工具呼叫；world_state 列出的 SKILL.md 不算', () => {
  const ts = '2026-12-30T00:00:00Z'
  const call = { timestamp: ts, type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'cat ~/.codex/skills/mcpost/SKILL.md' } }
  assert.deepEqual(codexEventsFromLine(call, 'r1').map((e) => e.skill), ['mcpost'])
  assert.deepEqual(codexEventsFromLine({ timestamp: ts, type: 'world_state', payload: { host_skills: '/Users/me/.codex/skills/a/SKILL.md' } }, 'r1'), [])
  assert.deepEqual(codexEventsFromLine({ timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '$mcvideo 做一支' }] } }, 'r1').map((e) => e.skill), ['mcvideo'])
})

test('mergeUsage：以對話計；回推只補計數器開始之前；外掛名稱對得上', () => {
  const t = (d) => Date.parse(`2026-12-${d}T00:00:00Z`)
  const tracked = [
    { agent: 'claude-code', skill: 'mcpost', ts: t(20), session: 'a', estimated: false },
    { agent: 'claude-code', skill: 'mcpost', ts: t(20), session: 'a', estimated: false },
  ]
  const estimated = [
    { agent: 'claude-code', skill: 'mcpost', ts: t(10), session: 'old', estimated: true },
    { agent: 'claude-code', skill: 'mcpost', ts: t(25), session: 'dup', estimated: true }, // 計數器開始之後：丟掉
    { agent: 'claude-code', skill: 'design:ux-copy', ts: t(10), session: 'x', estimated: true },
    { agent: 'codex', skill: 'mcpost', ts: t(25), session: 'c', estimated: true }, // Codex 沒計數器：全算
  ]
  const m = mergeUsage(tracked, estimated)
  const items = [
    { agent: 'claude-code', name: 'mcpost' }, { agent: 'claude-code', name: 'ux-copy' },
    { agent: 'codex', name: 'mcpost' }, { agent: 'codex', name: 'never' },
  ]
  const since = t('01')
  assert.equal(applyUsage(items, m, since), 'estimated')
  assert.deepEqual(items.map((i) => i.uses90d), [2, 1, 1, 0])
  // 計數器 12/20 才開始、90 天從 12/1 算：前面那段是回推的，全部標估計（包括 0）
  assert.deepEqual(items.map((i) => i.usesEstimated), [true, true, true, true])
})

test('applyUsage：每一項自己標估計；計數器在 90 天開始前就在記＝真的 0，不是估計（makeclass#1655）', () => {
  const t = (d) => Date.parse(`2026-12-${d}T00:00:00Z`)
  const since = t('01')
  const tracked = [{ agent: 'claude-code', skill: 'mcpost', ts: t(20), session: 'a', estimated: false }]
  const estimated = [
    { agent: 'claude-code', skill: 'old-one', ts: t(10), session: 'o', estimated: true }, // 計數器早就開了：回推的不算
    { agent: 'codex', skill: 'mcvideo', ts: t(25), session: 'c', estimated: true },
  ]
  const m = mergeUsage(tracked, estimated, { 'claude-code': Date.parse('2026-08-01T00:00:00Z') })
  const items = [
    { agent: 'claude-code', name: 'mcpost' }, { agent: 'claude-code', name: 'old-one' },
    { agent: 'codex', name: 'mcvideo' }, { agent: 'other', name: 'x', uses90d: 3 },
  ]
  assert.equal(applyUsage(items, m, since), 'estimated')
  assert.deepEqual(items.map((i) => i.uses90d), [1, 0, 1, undefined])
  assert.deepEqual(items.map((i) => i.usesEstimated), [false, false, true, undefined])

  // 只有計數器記滿 90 天的 Agent：tracked
  const only = [{ agent: 'claude-code', name: 'mcpost' }]
  assert.equal(applyUsage(only, m, since), 'tracked')
  // 只有量不到的 Agent：none
  assert.equal(applyUsage([{ agent: 'other', name: 'x' }], m, since), 'none')
  // 紀錄檔最早一筆沒給、90 天內最早一筆在中間：估計
  const m2 = mergeUsage(tracked, [])
  assert.equal(applyUsage([{ agent: 'claude-code', name: 'mcpost' }], m2, since), 'estimated')
})

test('collectUsage：假的家目錄，讀紀錄檔＋回推，超過 90 天與太舊的檔不算', async () => {
  const home = mkdtempSync(join(tmpdir(), 'trk-'))
  const now = Date.parse('2027-01-01T00:00:00Z')
  mkdirSync(join(home, '.claude/projects/p'), { recursive: true })
  mkdirSync(join(home, '.codex/sessions/2026/12/30'), { recursive: true })
  writeFileSync(join(home, '.claude/skill-usage.jsonl'), [
    JSON.stringify({ ts: '2026-12-31T00:00:00Z', skill: 'wrap-up', source: 'slash', session: 's1' }),
    'not json',
    JSON.stringify({ ts: '2026-01-01T00:00:00Z', skill: 'wrap-up', source: 'slash', session: 'ancient' }),
  ].join('\n') + '\n')
  writeFileSync(join(home, '.claude/projects/p/s0.jsonl'),
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T00:00:00Z', sessionId: 's0', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'wrap-up' } }] } }) + '\n')
  const old = join(home, '.claude/projects/p/old.jsonl')
  writeFileSync(old, JSON.stringify({ type: 'user', timestamp: '2026-12-02T00:00:00Z', message: { content: '<command-name>/wrap-up</command-name>' } }) + '\n')
  utimesSync(old, new Date('2026-06-01'), new Date('2026-06-01'))
  writeFileSync(join(home, '.codex/sessions/2026/12/30/rollout-a.jsonl'), [
    JSON.stringify({ timestamp: '2026-12-30T00:00:00Z', type: 'world_state', payload: { x: '/h/.codex/skills/mcvideo/SKILL.md' } }),
    JSON.stringify({ timestamp: '2026-12-30T00:00:01Z', type: 'response_item', payload: { type: 'custom_tool_call', input: 'cat /h/.codex/skills/mcvideo/SKILL.md' } }),
  ].join('\n') + '\n')
  const items = [{ agent: 'claude-code', name: 'wrap-up' }, { agent: 'codex', name: 'mcvideo' }, { agent: 'codex', name: 'unused' }]
  const r = await collectUsage(items, { home, now })
  assert.equal(r.usageSource, 'estimated')
  // Claude 紀錄檔最早一筆是 2026-01-01（90 天以前）→ 計數器整段都在記：12/01 那筆回推不算、不是估計
  assert.deepEqual(items.map((i) => i.uses90d), [1, 1, 0])
  assert.deepEqual(items.map((i) => i.usesEstimated), [false, true, true])

  // 計數器 12/31 才開始：12/01 那筆從對話紀錄回推補上（太舊的檔照樣不讀），標估計
  writeFileSync(join(home, '.claude/skill-usage.jsonl'), JSON.stringify({ ts: '2026-12-31T00:00:00Z', skill: 'wrap-up', source: 'slash', session: 's1' }) + '\n')
  const again = [{ agent: 'claude-code', name: 'wrap-up' }]
  await collectUsage(again, { home, now })
  assert.deepEqual(again.map((i) => [i.uses90d, i.usesEstimated]), [[2, true]])
})

test('flags：skills 認得 --with-usage', () => {
  assert.deepEqual(unknownFlags(['scan', '--with-usage'], KNOWN.skills), [])
})

test('writeWithBackup：同一秒寫兩次，第一份備份（原檔）不會被蓋掉', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trk-'))
  const f = join(dir, 'settings.json')
  writeFileSync(f, 'original')
  const b1 = writeWithBackup(f, 'v2')
  const b2 = writeWithBackup(f, 'v3')
  assert.notEqual(b1, b2)
  assert.equal(readFileSync(b1, 'utf8'), 'original')
  assert.equal(readFileSync(b2, 'utf8'), 'v2')
  assert.equal(writeWithBackup(join(dir, 'new.json'), 'x'), null)
})
