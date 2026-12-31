import { posix } from 'node:path'
import { requireThat } from './delivery-policy.mjs'

// Only added or modified ordinary prose files qualify. Don't infer scope
// from the last commit, extensions alone, or a truncated list from GitHub.
const prose = /^(?:(?:deploy\/|packages\/compose-core\/)?README|docs\/(?:specs\/)?[\w.-]+)\.md$/
export function docsOnly(raw) {
  const fields = raw.split('\0')
  if (fields.pop() !== '' || !fields.length || fields.length % 2) return false
  for (let i = 0; i < fields.length; i += 2) {
    const mode = /^:(000000|100644) 100644 [0-9a-f]+ [0-9a-f]+ ([AM])$/.exec(fields[i])
    const path = fields[i + 1]
    if (!mode || !prose.test(path) || path.endsWith('/AGENTS.md')) return false
  }
  return true
}

export function checkPage(file, text, tracked) {
  requireThat(/^#\s+\S/m.test(text) && !text.includes('\0'), file + '：缺少标题或不是文本')
  // Check repository paths only. Do not follow URLs or read link targets.
  const links = /(?:\]\(|^\[[^\]\n]+\]:\s*)<?([^\s)>]+)/gm
  for (const match of text.matchAll(links)) {
    const link = match[1]
    const path = link.split(/[?#]/)[0]
    if (!path || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(path)) continue
    const target = posix.join(posix.dirname(file), decodeURIComponent(path))
    if (!tracked.has(target.replace(/\/$/, ''))) {
      const line = text.slice(0,match.index).split('\n').length
      throw Error(file + ':' + line + '：请核对仓库内链接（目标未纳入版本控制）')
    }
  }
}

export function verification(git, base, tree) {
  if (!/^[0-9a-f]{40}$/.test(base)) return 'full'
  let raw
  try { raw = git('diff', '--raw', '-z', '--no-renames', base, tree, '--') }
  catch { return 'full' } // e.g. shallow checkout without the push base
  if (!docsOnly(raw)) return 'full'
  git('diff', '--check', base, tree, '--')
  const tracked = new Set(git('ls-tree', '-rzt', '--name-only', tree).split('\0').filter(Boolean))
  const fields = raw.split('\0')
  for (let i = 1; i < fields.length; i += 2) {
    const path = fields[i]
    checkPage(path, git('show', tree + ':' + path), tracked)
  }
  return 'docs'
}
