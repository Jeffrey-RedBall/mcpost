// Skill 捷徑不綁 Node 版本（fnm aliases/default），doctor 用真實路徑比對。跑法：npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stableSkillRoot, pointsInto } from '../bin/skill-link.mjs'

function fakeFnm({ aliasTo = 'v22.23.2' } = {}) {
  const fnm = join(realpathSync(mkdtempSync(join(tmpdir(), 'fnm-'))), 'fnm')
  for (const v of ['v22.23.2', 'v24.1.0']) mkdirSync(join(fnm, 'node-versions', v, 'installation', 'lib', 'node_modules', 'mcpost', 'skills', 'mcway'), { recursive: true })
  mkdirSync(join(fnm, 'aliases'), { recursive: true })
  if (aliasTo) symlinkSync(join(fnm, 'node-versions', aliasTo, 'installation'), join(fnm, 'aliases', 'default'))
  const pkg = join(fnm, 'node-versions', 'v22.23.2', 'installation', 'lib', 'node_modules', 'mcpost')
  return { fnm, pkg }
}

test('fnm 安裝、預設版本就是這一份 → 捷徑改指 aliases/default', () => {
  const { fnm, pkg } = fakeFnm()
  assert.equal(stableSkillRoot(pkg), join(fnm, 'aliases', 'default', 'lib', 'node_modules', 'mcpost'))
})

test('fnm 預設版本是別的版本 → 不換（那個版本不一定有裝 mcpost）', () => {
  const { pkg } = fakeFnm({ aliasTo: 'v24.1.0' })
  assert.equal(stableSkillRoot(pkg), pkg)
})

test('fnm 沒有 aliases/default → 不換', () => {
  const { pkg } = fakeFnm({ aliasTo: null })
  assert.equal(stableSkillRoot(pkg), pkg)
})

test('不是 fnm 安裝 → 原樣回傳', () => {
  for (const p of ['/opt/homebrew/lib/node_modules/mcpost', '/usr/local/lib/node_modules/mcpost']) assert.equal(stableSkillRoot(p), p)
})

test('doctor 比對：alias 路徑與版本路徑算同一份；別的版本、別的套件不算', () => {
  const { fnm, pkg } = fakeFnm()
  const alias = join(fnm, 'aliases', 'default', 'lib', 'node_modules', 'mcpost')
  assert.ok(pointsInto(alias, pkg))
  assert.ok(pointsInto(join(alias, 'skills', 'mcway'), pkg))
  assert.ok(pointsInto(pkg, pkg))
  assert.ok(!pointsInto(join(fnm, 'node-versions', 'v24.1.0', 'installation', 'lib', 'node_modules', 'mcpost'), pkg))
  assert.ok(!pointsInto(pkg + '-other', pkg), '前綴相同的別的資料夾不算')
  assert.ok(!pointsInto('/no/such/path', pkg))
})
