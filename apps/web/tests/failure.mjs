import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Keep geometry, not page content. In particular Monaco can also paint to canvas.
const conceal = `
  *, *::before, *::after, *::placeholder {
    -webkit-text-fill-color: transparent !important; -webkit-text-stroke: 0 !important;
    text-shadow: none !important; background-image: none !important; caret-color: transparent !important;
  }
  input, textarea, select, iframe, img, video, canvas, svg text, svg image, object, embed {
    visibility: hidden !important;
  }
  ::selection { color: transparent !important; background: transparent !important }
`

function structure(snapshot) {
  const lines = []
  for (const line of snapshot.split('\n')) {
    const role = line.match(/^( *)- (button|checkbox|combobox|dialog|group|heading|link|list|listitem|main|navigation|option|region|status|tab|tabpanel|textbox|toolbar|tree|treeitem)\b/)
    if (role) lines.push(role[0])
  }
  return lines.join('\n') + '\n'
}

export async function workbenchScenario(page, start, drive, folder = process.env.STUDIO_FAILURE_DIR) {
  let scenario = start
  try {
    await drive(name => { scenario = name })
  } catch (error) {
    // Only callers' static scenario names and numeric source locations leave the process.
    const line = error.stack?.match(/temporary\.mjs:(\d+)/)?.[1]
    const summary = scenario + (line ? ' temporary.mjs:' + line : '') +
      (error.name === 'TimeoutError' ? ' timeout' : ' failed')
    try {
      const out = folder || mkdtempSync(join(tmpdir(), 'studio-failure-'))
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'summary.txt'), summary + '\n')
      console.error('Workbench evidence:', out)
      const results = await Promise.allSettled([
        page.screenshot({ path: join(out, 'layout.png'), style: conceal, timeout: 5000 }),
        page.locator('body').ariaSnapshot({ timeout: 5000 }).then(snapshot =>
          writeFileSync(join(out, 'roles.txt'), structure(snapshot)))
      ])
      if (results.some(r => r.status === 'rejected')) console.error('Incomplete workbench evidence')
    } catch { console.error('Cannot write workbench evidence') }
    throw Error(summary)
  }
}
