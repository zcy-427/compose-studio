import { isAlias, isMap, isScalar, isSeq, LineCounter, parseDocument, visit } from 'yaml'
import type { Document, ParsedNode, YAMLParseError } from 'yaml'

export const sourceLimits = Object.freeze({ bytes: 1024 * 1024, aliases: 100, depth: 128 })

export type SourceFile = Readonly<{ id: string; path: string; text: string }>
type Path = readonly (string | number)[]

export interface SourceRef {
  fileId: string
  localRevision: number
  pathSegments: Path
  kind: 'map' | 'sequence' | 'scalar' | 'alias'
  start: number
  end: number
  line: number
  column: number
}

type IssueCode =
  | 'YAML_SYNTAX_ERROR' | 'YAML_MULTIPLE_DOCUMENTS' | 'YAML_UNKNOWN_TAG'
  | 'YAML_UNRESOLVED_ALIAS' | 'YAML_COMPLEX_KEY' | 'YAML_EMPTY' | 'YAML_WARNING'
  | 'YAML_SIZE_LIMIT' | 'YAML_ALIAS_LIMIT' | 'YAML_DEPTH_LIMIT'

export interface SourceIssue {
  code: IssueCode
  fileId: string
  line: number
  column: number
  offset: number
}

export interface SourceAnalysis {
  file: SourceFile
  localRevision: number
  status: 'parsed' | 'syntax-error' | 'unverified' | 'rejected'
  issues: SourceIssue[]
  references: SourceRef[]
}

// The parser reports a missing closing quote at EOF, often on the next line.
function syntaxOffset(doc: Document.Parsed, error: YAMLParseError): number {
  let offset = error.pos[0]
  if (error.code === 'MISSING_CHAR') {
    visit(doc, {
      Scalar(_, node) {
        if (node.range?.[1] === offset &&
            (node.type === 'QUOTE_DOUBLE' || node.type === 'QUOTE_SINGLE')) {
          offset = node.range[0]
          return visit.BREAK
        }
      }
    })
  }
  return offset
}

/** Parse one in-memory source. No Compose evaluation or external resolution. */
export function analyzeSource(input: SourceFile, localRevision = 0): SourceAnalysis {
  return inspect(input, localRevision)
}

// Inspect the write set, not a merged environment. An unsupported document
// must not hide a syntax error in another file.
export function checkSaveSources(files: readonly SourceFile[]) {
  const issues: SourceIssue[] = []
  let incomplete = false
  for (const file of files) {
    const source = analyzeSource(file)
    if (source.status === 'syntax-error') issues.push(...source.issues)
    else if (source.status !== 'parsed') incomplete = true
  }
  return { issues, incomplete }
}

// Evaluation reuses the validated nodes, but the public analysis stays serializable.
export function parseSource(input: SourceFile, localRevision: number) {
  const refs = new Map<ParsedNode, SourceRef>()
  let root: ParsedNode | undefined
  const analysis = inspect(input, localRevision, (node, ref) => {
    root ??= node
    refs.set(node, ref)
  })
  return { analysis, root, refs }
}

function inspect(input: SourceFile, localRevision: number,
                 record?: (node: ParsedNode, ref: SourceRef) => void): SourceAnalysis {
  const file = { id: input.id, path: input.path, text: input.text }
  const { text } = file
  const base = { file, localRevision }
  const lines = new LineCounter()
  function location(offset: number) {
    if (offset === 0) return { fileId: file.id, line: 1, column: 1 }
    const { line, col } = lines.linePos(offset)
    return { fileId: file.id, line, column: col }
  }
  function stop(status: Exclude<SourceAnalysis['status'], 'parsed'>,
                code: IssueCode, offset = 0): SourceAnalysis {
    const issue = { code, offset, ...location(offset) }
    return { ...base, status, issues: [issue], references: [] }
  }

  if (text.length > sourceLimits.bytes || new TextEncoder().encode(text).length > sourceLimits.bytes) {
    return stop('rejected', 'YAML_SIZE_LIMIT')
  }

  // Replace lone CR only in the parser view; UTF-16 offsets stay identical.
  const doc = parseDocument(text.replace(/\r(?!\n)/g, '\n'), {
    lineCounter: lines, prettyErrors: false, schema: 'core', resolveKnownTags: false,
    uniqueKeys: false // Check once per map below, rather than scanning all preceding keys.
  })
  const exhausted = doc.errors.find(e => e.code === 'RESOURCE_EXHAUSTION')
  if (exhausted) return stop('rejected', 'YAML_DEPTH_LIMIT', exhausted.pos[0])
  const syntax = doc.errors.find(e => e.code !== 'MULTIPLE_DOCS' && e.code !== 'TAG_RESOLVE_FAILED')
  if (syntax) return stop('syntax-error', 'YAML_SYNTAX_ERROR', syntaxOffset(doc, syntax))
  const multiple = doc.errors.find(e => e.code === 'MULTIPLE_DOCS')
  if (multiple) return stop('unverified', 'YAML_MULTIPLE_DOCUMENTS', multiple.pos[0])
  if (!doc.contents || (isScalar(doc.contents) && !doc.contents.tag &&
      doc.contents.type === 'PLAIN' && !doc.contents.source)) {
    return stop('unverified', 'YAML_EMPTY')
  }

  const references: SourceRef[] = []
  // Count transitive alias uses without materializing any expanded subtree.
  // Infinity marks an anchor whose own subtree is still being visited.
  const anchors = new Map<string, number>()
  let expansions = 0
  function index(node: ParsedNode, path: Path): SourceAnalysis | undefined {
    const [start, end] = node.range
    if (path.length > sourceLimits.depth) return stop('rejected', 'YAML_DEPTH_LIMIT', start)
    // An escaped quote at EOF is part of the value, not a closing delimiter.
    if (isScalar(node) && end === text.length &&
        (node.type === 'QUOTE_DOUBLE' || node.type === 'QUOTE_SINGLE')) {
      const escape = node.type === 'QUOTE_DOUBLE' ? '\\' : "'"
      let cursor = end - 1
      while (cursor > start + 1 && text[cursor - 1] === escape) cursor--
      if ((end - 1 - cursor) % 2) return stop('syntax-error', 'YAML_SYNTAX_ERROR', start)
    }
    const kind = isAlias(node) ? 'alias' : isMap(node) ? 'map' : isSeq(node) ? 'sequence' : 'scalar'
    const ref: SourceRef = { ...location(start), localRevision, pathSegments: path, kind, start, end }
    references.push(ref)
    record?.(node, ref)
    if (isAlias(node)) {
      const cost = anchors.get(node.source)
      if (cost === undefined) return stop('unverified', 'YAML_UNRESOLVED_ALIAS', start)
      expansions += 1 + cost
      if (expansions > sourceLimits.aliases) return stop('rejected', 'YAML_ALIAS_LIMIT', start)
      return
    }

    const before = expansions
    if (node.anchor) anchors.set(node.anchor, Infinity)
    if (isMap(node)) {
      const keys = new Set<string>()
      for (const pair of node.items) {
        if (!isScalar(pair.key)) return stop('unverified', 'YAML_COMPLEX_KEY', pair.key.range[0])
        const name = pair.key.source ?? ''
        if (keys.has(name)) return stop('syntax-error', 'YAML_SYNTAX_ERROR', pair.key.range[0])
        keys.add(name)
        if (pair.key.anchor) anchors.set(pair.key.anchor, 0)
        // Long-form relationships point at the name, not the first option
        // beneath it. Keep key locations internal to the evaluation pass.
        if (record) {
          const [start, end] = pair.key.range
          record(pair.key, { ...location(start), localRevision, pathSegments: [...path, name],
            kind: 'scalar', start, end })
        }
        if (pair.value) {
          const failure = index(pair.value, [...path, name])
          if (failure) return failure
        }
      }
    } else if (isSeq(node)) {
      for (const [i, item] of node.items.entries()) {
        const failure = index(item, [...path, i])
        if (failure) return failure
      }
    }
    if (node.anchor && anchors.get(node.anchor) === Infinity) {
      anchors.set(node.anchor, expansions - before)
    }
  }

  const failure = index(doc.contents, [])
  if (failure) return failure
  const warning = doc.errors[0] ?? doc.warnings[0]
  if (warning) {
    const code = warning.code === 'TAG_RESOLVE_FAILED' ? 'YAML_UNKNOWN_TAG' : 'YAML_WARNING'
    return stop('unverified', code, warning.pos[0])
  }
  return { ...base, status: 'parsed', issues: [], references }
}
