// mcpost skills scan（MakeClass #1475）
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseFrontmatter, parseGithubRemote, repoFromPackage, pluginDirName, decideOrigin, cleanDescription, collectSkills } from '../bin/skills-scan.mjs'
import { unknownFlags, KNOWN } from '../bin/flags.mjs'

test('parseFrontmatter：單行、多行 > 寫法、沒有 frontmatter', () => {
  assert.deepEqual(parseFrontmatter('---\nname: a\ndescription: "hi"\n---\nbody'), { name: 'a', description: 'hi' })
  assert.equal(parseFrontmatter('---\nname: a\ndescription: >\n  line one\n  line two\n---\n').description, 'line one line two')
  assert.deepEqual(parseFrontmatter('# no fm'), {})
})

test('parseGithubRemote／repoFromPackage：https、ssh、git+、簡寫；不是 GitHub 回 null', () => {
  assert.equal(parseGithubRemote('https://github.com/o/r.git'), 'o/r')
  assert.equal(parseGithubRemote('git@github.com:o/r.git\n'), 'o/r')
  assert.equal(parseGithubRemote('https://gitlab.com/o/r'), null)
  assert.equal(repoFromPackage({ repository: { url: 'git+https://github.com/Jeffrey-RedBall/mcpost.git' } }), 'Jeffrey-RedBall/mcpost')
  assert.equal(repoFromPackage({ repository: 'o/r' }), 'o/r')
  assert.equal(repoFromPackage({}), null)
})

test('pluginDirName：去掉 ~gN 世代尾巴', () => {
  assert.deepEqual(pluginDirName('design~g2'), { name: 'design', gen: 2 })
  assert.deepEqual(pluginDirName('marketing'), { name: 'marketing', gen: 0 })
})

test('decideOrigin：照 SPEC §4.3 的順序，不確定的不猜', () => {
  const base = { isLink: false, real: '/x', inNodeModules: false, inPlugins: false, gitOwner: null, githubUser: null }
  assert.equal(decideOrigin({ ...base, isLink: true, inNodeModules: true, gitOwner: 'me', githubUser: 'me' }), 'external')
  assert.equal(decideOrigin({ ...base, gitOwner: 'Me', githubUser: 'me' }), 'self')
  assert.equal(decideOrigin({ ...base, isLink: true, gitOwner: 'other', githubUser: 'me' }), 'external')
  assert.equal(decideOrigin({ ...base, gitOwner: 'other', githubUser: 'me' }), 'unknown')
  assert.equal(decideOrigin({ ...base, gitOwner: 'me' }), 'unknown')
  assert.equal(decideOrigin(base), 'unknown')
  // 自己發的 npm 套件（package.json 的 GitHub owner＝使用者）→ 自己開發；別人的套件照樣是外掛
  assert.equal(decideOrigin({ ...base, isLink: true, inNodeModules: true, pkgOwner: 'Me', githubUser: 'me' }), 'self')
  assert.equal(decideOrigin({ ...base, isLink: true, inNodeModules: true, pkgOwner: 'other', githubUser: 'me' }), 'external')
  assert.equal(decideOrigin({ ...base, isLink: true, inNodeModules: true, pkgOwner: 'me' }), 'external')
})

test('cleanDescription：疑似金鑰整段不送、路徑裡的使用者名稱拿掉、截 1,000 字', () => {
  assert.equal(cleanDescription('key sk-ant-api03-' + 'a'.repeat(40)).text, null)
  assert.equal(cleanDescription('key sk-ant-api03-' + 'a'.repeat(40)).secret, true)
  assert.equal(cleanDescription('see /Users/bob/x and /home/amy/y', '/Users/zz').text, 'see ~/x and ~/y')
  assert.equal(cleanDescription('a'.repeat(1500)).text.length, 1000)
  assert.equal(cleanDescription('').text, null)
})

test('collectSkills：個人、Codex 內建、claude.ai 同步、外掛取最新世代；商店快取與專案預設不掃', () => {
  const home = mkdtempSync(join(tmpdir(), 'mcscan-'))
  const skill = (dir, name, desc = 'd') => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n`) }
  skill(join(home, '.claude/skills/mine'), 'mine')
  skill(join(home, '.codex/skills/cx'), 'cx')
  skill(join(home, '.codex/skills/.system/imagegen'), 'imagegen')
  skill(join(home, '.claude/skills/synced/acct/docx'), 'docx')
  skill(join(home, '.claude/plugins/synced/acct/design~g1/skills/old'), 'old')
  skill(join(home, '.claude/plugins/synced/acct/design~g2/skills/critique'), 'critique')
  skill(join(home, '.claude/plugins/marketplaces/m/x/skills/cached'), 'cached')
  // npm 套件裝的捷徑
  const pkg = join(home, 'lib/node_modules/mcpost')
  skill(join(pkg, 'skills/mcway'), 'mcway')
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'mcpost', repository: 'Jeffrey-RedBall/mcpost' }))
  symlinkSync(join(pkg, 'skills/mcway'), join(home, '.claude/skills/mcway'))
  const cwd = join(home, 'proj-客戶')
  skill(join(cwd, '.claude/skills/p'), 'p')

  const { items } = collectSkills({ home, cwd })
  const by = Object.fromEntries(items.map((i) => [`${i.agent}/${i.name}`, i]))
  assert.equal(by['claude-code/mine'].scope, 'personal')
  assert.equal(by['claude-code/mine'].locationLabel, '~/.claude/skills')
  assert.equal(by['codex/cx'].scope, 'personal')
  assert.equal(by['codex/imagegen'].scope, 'builtin')
  assert.equal(by['claude-code/docx'].locationLabel, 'claude.ai 同步')
  assert.ok(by['claude-code/design:critique'])
  assert.equal(by['claude-code/design:old'], undefined)
  assert.equal(by['claude-code/cached'], undefined)
  assert.equal(by['claude-code/p'], undefined)
  assert.equal(by['claude-code/mcway'].origin, 'external')
  assert.equal(by['claude-code/mcway'].locationLabel, 'npm:mcpost')
  assert.equal(by['claude-code/mcway'].repo, 'Jeffrey-RedBall/mcpost')
  assert.match(by['claude-code/mine'].contentHash, /^[a-f0-9]{64}$/)
  // 不會有完整路徑
  assert.ok(!JSON.stringify(items).includes(home))

  const withProject = collectSkills({ home, cwd, project: true }).items
  assert.equal(withProject.find((i) => i.name === 'p').locationLabel, '專案:proj-客戶')
})

test('flags：skills 的旗標都認得', () => {
  assert.deepEqual(unknownFlags(['scan', '--dry-run', '--yes', '--project', '--device', 'm', '--github', 'g', '--token', 't'], KNOWN.skills), [])
})
