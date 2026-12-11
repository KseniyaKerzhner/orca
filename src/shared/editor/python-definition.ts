export type PythonDocument = { filePath: string; text: string }

export type PythonNavigationOperation =
  | 'definition'
  | 'typeDefinition'
  | 'references'
  | 'documentHighlight'
  | 'documentSymbol'
  | 'workspaceSymbol'

export type PythonDefinitionRequest = {
  worktreeId: string
  operation?: PythonNavigationOperation
  query?: string
  includeDeclaration?: boolean
  source: PythonDocument
  openDocuments: PythonDocument[]
  line: number
  column: number
}

export type PythonDefinition = {
  filePath: string
  relativePath: string
  readOnly?: true
  line: number
  column: number
  endLine: number
  endColumn: number
  highlightKind?: number
  symbol?: { name: string; kind: number; containerName?: string }
}

export type PythonDefinitionResult =
  | { status: 'ok'; definitions: PythonDefinition[] }
  | { status: 'unavailable' | 'failed' }
