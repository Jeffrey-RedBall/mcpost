// Skill 捷徑要指向哪裡、怎麼判斷「指的是同一份安裝」。
//
// 為什麼需要這支（2026-12-26）：
//   用 fnm 裝 Node 的人，全域套件在 ~/.local/share/fnm/node-versions/v22.23.2/installation/lib/node_modules/mcpost，
//   捷徑寫死這條路徑，換 Node 版本就指到不存在的地方，Skill 整批消失。
//   fnm 另有 aliases/default（指向預設版本的 installation），捷徑改指那裡就會跟著預設版本走。
//
//   doctor 原本用字串比對捷徑與 PKG_DIR，aliases/default 與 node-versions/… 寫法不同就誤報「指向別處」。
//   所以比對前兩邊都先解析成真實路徑。
import { realpathSync } from 'node:fs'

const FNM_RE = /^(.*)\/node-versions\/[^/]+\/installation(\/.*)?$/

/**
 * 給捷徑用的套件路徑：fnm 安裝且 aliases/default 正好是這一份 → 改用 alias 路徑；其他情況原樣回傳。
 * 只在「alias 解析後等於目前這份安裝」時才換，避免指到另一個版本（那個版本可能沒裝 mcpost）。
 */
export function stableSkillRoot(pkgDir, { realpath = realpathSync } = {}) {
  const m = FNM_RE.exec(pkgDir)
  if (!m) return pkgDir
  const [, fnmDir, rest = ''] = m
  const installation = pkgDir.slice(0, pkgDir.length - rest.length)
  const alias = `${fnmDir}/aliases/default`
  try {
    if (realpath(alias) !== realpath(installation)) return pkgDir
  } catch {
    return pkgDir
  }
  return alias + rest
}

/** 捷徑目標是不是這一份安裝（或它底下）。兩邊都解析成真實路徑再比；解析失敗就用原字串。 */
export function pointsInto(target, pkgDir, { realpath = realpathSync } = {}) {
  const real = (p) => { try { return realpath(p) } catch { return p } }
  const t = real(target)
  const pkg = real(pkgDir)
  return t === pkg || t.startsWith(pkg + '/')
}
