import { stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app, type WebContents } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { splitWorktreeIdForFilesystem } from '../../shared/worktree/id'
import type {
  PythonDefinition,
  PythonDefinitionRequest,
  PythonDefinitionResult,
  PythonNavigationOperation
} from '../../shared/editor/python-definition'
import { resolveDesktopAuthorizedPath } from './filesystem/access/local-file-access-resolution'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { createSenderScopedRequestCancellations } from './renderer-requests/sender-scoped-request-cancellation'
import {
  findPyright,
  startPyright,
  type PyrightNavigationResult
} from './python-definition-session'
import {
  findPythonDefinitionEnvironment,
  findPythonStandardLibrary,
  findPythonStandardStubs,
  pythonPathWithin,
  resolvePythonLibraryFile,
  type PythonLibraryRoot
} from './python-definition-environment'

const navigationOperations: readonly PythonNavigationOperation[] = [
  'definition',
  'typeDefinition',
  'references',
  'documentHighlight',
  'documentSymbol',
  'workspaceSymbol'
]

type PythonDefinitionLibraries = {
  sitePackages?: PythonLibraryRoot
  standardLibrary?: PythonLibraryRoot
  standardStubs?: PythonLibraryRoot
}

type DefinitionSession = {
  pyright: ReturnType<typeof startPyright>
  libraries: PythonDefinitionLibraries
}

type ResolvedPythonDefinition = {
  definition: PythonDefinition
  standard?: { kind: 'source' | 'stub'; module: string }
}

function projectPythonPath(root: string, filePath: string): string | undefined {
  const path = pythonPathWithin(root, filePath)
  if (
    !path ||
    !/\.pyi?$/i.test(path) ||
    path.split(sep).some((part) => /^(site-packages|typeshed-fallback)$/i.test(part))
  ) {
    return undefined
  }
  return path
}

async function resolveDefinition(
  result: PyrightNavigationResult,
  sourceUri: string,
  root: string,
  worktreePath: string,
  store: Store,
  libraries: PythonDefinitionLibraries
): Promise<ResolvedPythonDefinition | undefined> {
  const location = 'location' in result ? result.location : result
  const uri =
    'uri' in location ? location.uri : 'targetUri' in location ? location.targetUri : sourceUri
  const { start, end } = 'range' in location ? location.range : location.targetSelectionRange
  const symbol =
    'location' in result
      ? { name: result.name, kind: result.kind, containerName: result.containerName }
      : undefined
  try {
    const targetPath = fileURLToPath(uri)
    const range = {
      line: start.line + 1,
      column: start.character + 1,
      endLine: end.line + 1,
      endColumn: end.character + 1,
      symbol,
      highlightKind: 'kind' in result && !symbol ? result.kind : undefined
    }
    const dependency = await resolvePythonLibraryFile(
      targetPath,
      libraries.sitePackages,
      'dependency'
    )
    if (dependency) {
      return {
        definition: { filePath: dependency, relativePath: dependency, readOnly: true, ...range }
      }
    }
    const source = await resolvePythonLibraryFile(targetPath, libraries.standardLibrary, 'stdlib')
    const libraryPath =
      source ?? (await resolvePythonLibraryFile(targetPath, libraries.standardStubs, 'stub'))
    const libraryRoot = source ? libraries.standardLibrary : libraries.standardStubs
    const libraryModule =
      libraryPath && libraryRoot && pythonPathWithin(libraryRoot.canonicalPath, libraryPath)
    if (libraryPath && libraryModule) {
      return {
        standard: {
          kind: source ? 'source' : 'stub',
          module: libraryModule
            .split(sep)
            .join('/')
            .replace(/(?:\/__init__)?\.pyi?$/i, '')
            .toLowerCase()
        },
        definition: { filePath: libraryPath, relativePath: libraryPath, readOnly: true, ...range }
      }
    }
    const filePath = await resolveDesktopAuthorizedPath(targetPath, store)
    const path = projectPythonPath(root, filePath)
    if (path && (await stat(filePath)).isFile()) {
      return {
        definition: {
          filePath: join(worktreePath, path),
          relativePath: path.split(sep).join('/'),
          ...range
        }
      }
    }
  } catch {
    // Results can disappear on disk while the server is resolving them.
  }
  return undefined
}

export function registerPythonDefinitionHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  const requests = createSenderScopedRequestCancellations()
  const byOwner = new Map<WebContents, Map<string, DefinitionSession>>()
  function sessionsFor(owner: WebContents) {
    const existing = byOwner.get(owner)
    if (existing) {
      return existing
    }
    const sessions = new Map<string, DefinitionSession>()
    const close = (): void => {
      for (const session of sessions.values()) {
        session.pyright.stop()
      }
      sessions.clear()
    }
    owner.on('did-navigate', close)
    owner.on('render-process-gone', close)
    owner.once('destroyed', () => {
      close()
      byOwner.delete(owner)
    })
    byOwner.set(owner, sessions)
    return sessions
  }
  app.once('will-quit', () => {
    for (const sessions of byOwner.values()) {
      for (const session of sessions.values()) {
        session.pyright.stop()
      }
    }
  })

  ipc.handle('pythonDefinition:release', (event, worktreeId: string) => {
    for (const operation of navigationOperations) {
      requests.cancel(event, `${worktreeId}:${operation}`)
    }
    const sessions = byOwner.get(event.sender)
    sessions?.get(worktreeId)?.pyright.stop()
    sessions?.delete(worktreeId)
  })
  ipc.handle(
    'pythonDefinition:locate',
    async (event, args: PythonDefinitionRequest): Promise<PythonDefinitionResult> => {
      if (process.platform !== 'win32' || !args || typeof args.worktreeId !== 'string') {
        return { status: 'failed' }
      }
      const workspace = splitWorktreeIdForFilesystem(args.worktreeId)
      if (!workspace || !/^[a-z]:[\\/]/i.test(workspace.worktreePath)) {
        return { status: 'failed' }
      }
      const { worktreePath } = workspace
      const operation = args.operation ?? 'definition'
      if (!navigationOperations.includes(operation)) {
        return { status: 'failed' }
      }
      const requestKey = `${args.worktreeId}:${operation}`
      const request = requests.begin(event, requestKey)
      try {
        const root = await resolveDesktopAuthorizedPath(worktreePath, store)
        const source = await resolveDesktopAuthorizedPath(args.source.filePath, store)
        if (!projectPythonPath(root, source) || event.sender.isDestroyed()) {
          return { status: 'failed' }
        }
        const documents = await Promise.all(
          args.openDocuments.map(async (document) => {
            try {
              const filePath = await resolveDesktopAuthorizedPath(document.filePath, store)
              return projectPythonPath(root, filePath) ? { filePath, text: document.text } : null
            } catch {
              return null
            }
          })
        )
        if (request?.signal.aborted || event.sender.isDestroyed()) {
          return { status: 'failed' }
        }
        const sessions = sessionsFor(event.sender)
        let session = sessions.get(args.worktreeId)
        if (!session || session.pyright.closed) {
          const [command, environment] = await Promise.all([
            findPyright(),
            findPythonDefinitionEnvironment(root)
          ])
          if (request?.signal.aborted || event.sender.isDestroyed()) {
            return { status: 'failed' }
          }
          if (!command) {
            return { status: 'unavailable' }
          }
          const [standardLibrary, standardStubs] = await Promise.all([
            findPythonStandardLibrary(environment?.interpreter),
            findPythonStandardStubs(command.entry)
          ])
          if (request?.signal.aborted || event.sender.isDestroyed()) {
            return { status: 'failed' }
          }
          const current = sessions.get(args.worktreeId)
          session =
            current && !current.pyright.closed
              ? current
              : {
                  pyright: startPyright(root, command, environment?.interpreter),
                  libraries: {
                    sitePackages: environment?.sitePackages,
                    standardLibrary,
                    standardStubs
                  }
                }
          sessions.set(args.worktreeId, session)
        }
        const { pyright, libraries } = session
        const result = await pyright.navigate(
          source,
          [
            ...documents.filter((document) => document && document.filePath !== source),
            { filePath: source, text: args.source.text }
          ].filter((document) => document !== null),
          { line: args.line - 1, character: args.column - 1 },
          operation,
          typeof args.query === 'string' ? args.query.slice(0, 200) : '',
          args.includeDeclaration === true
        )
        const locations = Array.isArray(result) ? result : result ? [result] : []
        const sourceUri = pathToFileURL(source).href
        const definitions = await Promise.all(
          locations.map((location) =>
            resolveDefinition(location, sourceUri, root, worktreePath, store, libraries)
          )
        )
        if (request?.signal.aborted) {
          return { status: 'failed' }
        }
        const standardSourceModules = new Set(
          definitions.flatMap((result) =>
            result?.standard?.kind === 'source' ? [result.standard.module] : []
          )
        )
        return {
          status: 'ok',
          definitions: definitions.flatMap((result) =>
            result &&
            (result.standard?.kind !== 'stub' || !standardSourceModules.has(result.standard.module))
              ? [result.definition]
              : []
          )
        }
      } catch {
        return { status: 'failed' }
      } finally {
        requests.finish(event, requestKey, request)
      }
    }
  )
}
