import { spawnProcess } from '@orca/process-host'
import { stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getOrcaPythonServerEntry } from '../startup/orca-python-edition'
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter
} from 'vscode-jsonrpc/node.js'
import type {
  PythonDocument,
  PythonNavigationOperation
} from '../../shared/editor/python-definition'

type Position = { line: number; character: number }
type Range = { start: Position; end: Position }
export type PyrightLocation =
  | { uri: string; range: Range }
  | { targetUri: string; targetSelectionRange: Range }

export type PyrightNavigationResult =
  | PyrightLocation
  | { range: Range; kind?: number }
  | { name: string; kind: number; containerName?: string; location: { uri: string; range: Range } }

const navigationMethods: Record<PythonNavigationOperation, string> = {
  definition: 'textDocument/definition',
  typeDefinition: 'textDocument/typeDefinition',
  references: 'textDocument/references',
  documentHighlight: 'textDocument/documentHighlight',
  documentSymbol: 'textDocument/documentSymbol',
  workspaceSymbol: 'workspace/symbol'
}

type PyrightCommand = { node: string; entry: string; electron?: boolean }

async function firstExistingFile(paths: string[]): Promise<string | undefined> {
  const files = await Promise.all(
    paths
      .filter(isAbsolute)
      .map(async (path) => ((await stat(path).catch(() => undefined))?.isFile() ? path : undefined))
  )
  return files.find((path) => path !== undefined)
}

export async function findPyright(): Promise<PyrightCommand | undefined> {
  const bundledEntry = getOrcaPythonServerEntry()
  if (bundledEntry && !process.env.ORCA_PYRIGHT_SERVER_JS) {
    return { node: process.execPath, entry: bundledEntry, electron: true }
  }
  const paths = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)
  const configured = process.env.ORCA_PYRIGHT_SERVER_JS
  const [node, entry] = await Promise.all([
    firstExistingFile(paths.map((path) => join(path, 'node.exe'))),
    firstExistingFile(
      configured
        ? [configured]
        : paths.map((path) => join(path, 'node_modules', 'pyright', 'langserver.index.js'))
    )
  ])
  return node && entry ? { node, entry } : undefined
}

export function startPyright(root: string, command: PyrightCommand, pythonPath?: string) {
  const child = spawnProcess({
    program: command.node,
    args: [command.entry, '--stdio'],
    cwd: root,
    env: command.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env
  })
  child.stderr.resume()
  const connection = createMessageConnection(
    new StreamMessageReader(child.stdout),
    new StreamMessageWriter(child.stdin)
  )
  const opened = new Map<string, { text: string; version: number }>()
  const rootUri = pathToFileURL(root).href
  let closed = false
  function stop(): void {
    if (!closed) {
      closed = true
      connection.dispose()
      child.kill()
    }
  }
  child.once('error', stop)
  child.once('exit', stop)
  child.stderr.once('error', stop)
  connection.onClose(stop)
  connection.onRequest('workspace/configuration', (params: { items: { section?: string }[] }) =>
    params.items.map(({ section }) => (section === 'python' && pythonPath ? { pythonPath } : {}))
  )
  connection.onRequest('workspace/workspaceFolders', () => [{ uri: rootUri, name: root }])
  connection.listen()
  const ready = sendWithTimeout('initialize', {
    processId: process.pid,
    rootUri,
    workspaceFolders: [{ uri: rootUri, name: root }],
    capabilities: {
      general: { positionEncodings: ['utf-16'] },
      workspace: { configuration: true, workspaceFolders: true },
      textDocument: {
        definition: { linkSupport: true },
        typeDefinition: { linkSupport: true },
        documentSymbol: { hierarchicalDocumentSymbolSupport: false }
      }
    }
  }).then(() => connection.sendNotification('initialized', {}))
  // A workspace can close before its first request starts awaiting initialization.
  void ready.catch(stop)

  async function sendWithTimeout<T>(method: string, params: object): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        connection.sendRequest<T>(method, params),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            stop()
            reject(new Error('Pyright request timed out'))
          }, 20000)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    stop,
    get closed() {
      return closed
    },
    async navigate(
      source: string,
      documents: PythonDocument[],
      position: Position,
      operation: PythonNavigationOperation,
      query: string,
      includeDeclaration: boolean
    ) {
      await ready
      const sync: Promise<void>[] = []
      const next = new Set(documents.map(({ filePath }) => pathToFileURL(filePath).href))
      for (const uri of opened.keys()) {
        if (!next.has(uri)) {
          sync.push(connection.sendNotification('textDocument/didClose', { textDocument: { uri } }))
          opened.delete(uri)
        }
      }
      for (const { filePath, text } of documents) {
        const uri = pathToFileURL(filePath).href
        const previous = opened.get(uri)
        if (!previous) {
          opened.set(uri, { text, version: 1 })
          sync.push(
            connection.sendNotification('textDocument/didOpen', {
              textDocument: { uri, languageId: 'python', version: 1, text }
            })
          )
        } else if (text !== previous.text) {
          const version = previous.version + 1
          opened.set(uri, { text, version })
          sync.push(
            connection.sendNotification('textDocument/didChange', {
              textDocument: { uri, version },
              contentChanges: [{ text }]
            })
          )
        }
      }
      const textDocument = { uri: pathToFileURL(source).href }
      const params =
        operation === 'workspaceSymbol'
          ? { query }
          : {
              textDocument,
              position,
              ...(operation === 'references' ? { context: { includeDeclaration } } : {})
            }
      const [definition] = await Promise.all([
        sendWithTimeout<PyrightNavigationResult | PyrightNavigationResult[] | null>(
          navigationMethods[operation],
          params
        ),
        ...sync
      ])
      return definition
    }
  }
}
