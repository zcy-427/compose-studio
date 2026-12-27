import type { SourceFile, SourceIssue, SourceRef } from './source.ts'

export interface VariableScope {
  file?: Readonly<Record<string, string>>
  manual?: Readonly<Record<string, string | null>>
}

export interface EnvironmentInput {
  files: readonly SourceFile[]
  environment: { id: string; fileIds: readonly string[]; variables?: VariableScope }
  common?: VariableScope
  localRevision?: number
  variableGeneration?: number
}

export interface VariableBinding {
  name: string
  scope: 'environment' | 'common' | 'missing'
  input: 'manual' | 'file' | 'none'
  state: 'set' | 'empty' | 'missing'
  unresolved?: true
  ref: SourceRef
}

export interface Origin {
  ref: SourceRef
  keyRef?: SourceRef
  bindings: VariableBinding[]
  via?: SourceRef[]
}

export interface FieldSource {
  pathSegments: SourceRef['pathSegments']
  chain: Origin[]
}

export type Scalar = string | number | boolean | null
export type Value = Scalar | Value[] | { [key: string]: Value }

export interface EvaluationIssue {
  code: SourceIssue['code'] | 'FILE_SELECTION' | 'INPUT_LIMIT' | 'REQUIRED_VARIABLE_MISSING'
    | 'VARIABLE_UNSET' | 'INVALID_INTERPOLATION' | 'UNSUPPORTED_STRUCTURE' | 'EXTERNAL_REFERENCE'
  severity: 'warning' | 'error' | 'unverified' | 'rejected'
  fileId?: string
  line?: number
  column?: number
  offset?: number
  variable?: string
}

export interface Evaluation {
  environmentId: string
  localRevision: number
  variableGeneration: number
  status: 'evaluated' | 'error' | 'unverified' | 'rejected'
  value: { [key: string]: Value } | null
  sources: FieldSource[]
  issues: EvaluationIssue[]
}

// Keep each value with its origins until final list indices are known.
export interface Field {
  data: Scalar | Field[] | Map<string, Field>
  chain: Origin[]
}

export function issueAt(ref: SourceRef, code: EvaluationIssue['code'],
                        severity: EvaluationIssue['severity'], variable?: string): EvaluationIssue {
  const { fileId, start: offset, line, column } = ref
  return { code, severity, fileId, line, column, offset, ...(variable && { variable }) }
}
