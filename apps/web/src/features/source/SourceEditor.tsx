import { useLayoutEffect, useRef } from 'react'
import { editor } from 'monaco-editor/editor'
import EditorWorker from 'monaco-editor/editor/editor.worker?worker'
import 'monaco-editor/languages/definitions/yaml/register'
import 'monaco-editor/editor/browser/coreCommands'
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard'
import 'monaco-editor/editor/contrib/tokenization/browser/tokenization'
import 'monaco-editor/editor/contrib/wordOperations/browser/wordOperations'
import 'monaco-editor/editor/contrib/find/browser/findController'
import type { Project } from '../workspace/project'
import type { Range } from '../workspace/analysis'

Object.assign(self, { MonacoEnvironment: { getWorker: () => new EditorWorker() } })

export type Cursor = { fileId: string; line: number; column: number; offset: number }
type Props = {
  readOnly: boolean; file: Project['files'][number]; dark: boolean; jump?: Range; focus: boolean
  change: (id: string, text: string, before: Range, after: Range) => void; select: (cursor: Cursor) => void
}

// Monaco normalizes line endings and hides the BOM. Apply edits to the original
// text by line/column so untouched lines keep their exact bytes.
function lineStarts(text: string) {
  const starts = [text.startsWith('\uFEFF') ? 1 : 0]
  for (const m of text.matchAll(/\r\n?|\n/g)) starts.push(m.index + m[0].length)
  return starts
}
function point(lines: number[], offset: number) {
  let i = lines.length - 1
  while (i > 0 && lines[i] > offset) i--
  return { line: i + 1, column: Math.max(1, offset - lines[i] + 1) }
}

type Document = {
  model: editor.ITextModel; text: string; lines: number[]
  state?: editor.ICodeEditorViewState | null
}

export function SourceEditor(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const instance = useRef<editor.IStandaloneCodeEditor>(null)
  const docs = useRef(new Map<string, Document>())
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })

  useLayoutEffect(() => {
    const view = editor.create(host.current!, {
      readOnly: props.readOnly, domReadOnly: props.readOnly,
      model: null, automaticLayout: true, minimap: { enabled: false }, fontSize: 14, lineHeight: 23,
      lineNumbersMinChars: 3, scrollBeyondLastLine: false, padding: { top: 12 },
      tabSize: 2, detectIndentation: false, folding: false, glyphMargin: false,
      stickyScroll: { enabled: false }, links: false, dragAndDrop: false, wordBasedSuggestions: 'off',
      quickSuggestions: false, unicodeHighlight: { ambiguousCharacters: false, nonBasicASCII: false }
    })
    instance.current = view
    view.onDidChangeCursorSelection(({ selection }) => {
      const { file, select } = latest.current
      const doc = docs.current.get(file.id)
      if (!doc || doc.model !== view.getModel()) return
      const { startLineNumber: line, startColumn: column } = selection
      select({ fileId: file.id, line, column, offset: doc.lines[line - 1] + column - 1 })
    })
    return () => {
      instance.current = null
      view.dispose()
      for (const doc of docs.current.values()) doc.model.dispose()
      docs.current.clear()
    }
  }, [])

  const { file, dark, jump } = props
  useLayoutEffect(() => {
    instance.current?.updateOptions({ readOnly: props.readOnly, domReadOnly: props.readOnly })
  }, [props.readOnly])
  useLayoutEffect(() => { editor.setTheme(dark ? 'vs-dark' : 'vs') }, [dark])
  useLayoutEffect(() => {
    if (props.focus) instance.current?.focus()
  }, [props.focus])
  useLayoutEffect(() => {
    const view = instance.current!
    const { id, path, text } = latest.current.file
    let doc = docs.current.get(id)
    if (!doc) {
      const model = editor.createModel(text, 'yaml')
      const current: Document = { model, text, lines: lineStarts(text) }
      model.onDidChangeContent(({ changes, isFlush }) => {
        if (latest.current.readOnly || isFlush || !changes.length) return
        let before: Range, after: Range
        const starts = current.lines
        for (const { range, text } of changes) {
          const start = starts[range.startLineNumber - 1] + range.startColumn - 1
          const end = starts[range.endLineNumber - 1] + range.endColumn - 1
          before = { fileId: id, start, end }
          after = { fileId: id, start: start + text.length, end: start + text.length }
          current.text = current.text.slice(0, start) + text + current.text.slice(end)
        }
        current.lines = lineStarts(current.text)
        latest.current.change(id, current.text, before!, after!)
      })
      docs.current.set(id, current)
      doc = current
    }
    view.setModel(doc.model)
    view.updateOptions({ ariaLabel: path })
    if (doc.state) view.restoreViewState(doc.state)
    return () => { if (instance.current?.getModel()) doc.state = view.saveViewState() }
  }, [file.id, file.path])

  // External transactions (including history jumps) replace the model without
  // feeding Monaco's flush event back into the project command stream.
  useLayoutEffect(() => {
    const doc = docs.current.get(file.id)!
    if (doc.text === file.text) return
    doc.text = file.text
    doc.lines = lineStarts(file.text)
    doc.model.setValue(file.text)
  }, [file])

  useLayoutEffect(() => {
    if (!jump || jump.fileId !== latest.current.file.id) return
    const lines = docs.current.get(jump.fileId)!.lines
    const start = point(lines, jump.start)
    const end = point(lines, jump.end)
    const range = { startLineNumber: start.line, startColumn: start.column, endLineNumber: end.line, endColumn: end.column }
    const view = instance.current!
    view.layout()
    view.setSelection(range)
    // Monaco emits no selection change when the same range is already selected,
    // e.g. after switching environments that share the active source file.
    latest.current.select({ fileId: jump.fileId, ...start, offset: jump.start })
    view.revealRangeInCenter(range)
    view.focus()
  }, [jump])
  return <div className="source-editor" ref={host}/>
}
