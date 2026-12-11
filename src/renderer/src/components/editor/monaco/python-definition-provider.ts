import type * as Monaco from 'monaco-editor'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import {
  definitionLocation,
  recordPythonDefinitionJump
} from '@/lib/editor/python-definition-history'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { getEditorModelOwnerKey } from '../model-lifetime/identity/editor-model-owner'
import { toEditorModelUri } from '../model-lifetime/identity/editor-model-uri'
import type {
  PythonDefinition,
  PythonDefinitionRequest
} from '../../../../../shared/editor/python-definition'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'

import { installPythonEditorActions } from './python-editor-actions'

type File = ReturnType<typeof useAppStore.getState>['openFiles'][number]

export function registerPythonDefinitions(monaco: typeof Monaco): void {
  const { locatePythonDefinition, releasePythonDefinition } = window.api?.fs ?? {}
  if (
    !navigator.userAgent.includes('Windows') ||
    !locatePythonDefinition ||
    !releasePythonDefinition
  ) {
    return
  }

  const locate: NonNullable<typeof locatePythonDefinition> = locatePythonDefinition
  const release: (worktreeId: string) => Promise<void> = releasePythonDefinition
  const sessions = new Set<string>()
  const previews = new Map<string, { model: Monaco.editor.ITextModel; worktreeId: string }>()
  const targets = new WeakMap<Monaco.editor.ITextModel, Map<string, PythonDefinition>>()
  let notifiedMissingServer = false

  const isLocalPython = (file: File, state: ReturnType<typeof useAppStore.getState>): boolean =>
    file.mode === 'edit' &&
    file.language === 'python' &&
    !file.isUntitled &&
    !file.readOnly &&
    /^[a-z]:[\\/]/i.test(splitWorktreeIdForFilesystem(file.worktreeId)?.worktreePath ?? '') &&
    getEditorModelOwnerKey(file, state) === ''

  function sourceFor(model: Monaco.editor.ITextModel) {
    const state = useAppStore.getState()
    return state.openFiles.find(
      (file) =>
        file.worktreeId === state.activeWorktreeId &&
        isLocalPython(file, state) &&
        toEditorModelUri(file.filePath) === model.uri.toString()
    )
  }

  function releaseUnusedWorktrees(): void {
    const state = useAppStore.getState()
    for (const worktreeId of sessions) {
      if (
        state.openFiles.some((file) => file.worktreeId === worktreeId && isLocalPython(file, state))
      ) {
        continue
      }
      sessions.delete(worktreeId)
      void release(worktreeId).catch(() => undefined)
      for (const [uri, preview] of previews) {
        if (preview.worktreeId === worktreeId) {
          preview.model.dispose()
          previews.delete(uri)
        }
      }
    }
  }

  useAppStore.subscribe((state, previous) => {
    if (state.openFiles !== previous.openFiles && sessions.size) {
      releaseUnusedWorktrees()
    }
  })

  async function query(
    model: Monaco.editor.ITextModel,
    position: Monaco.IPosition,
    options: Pick<PythonDefinitionRequest, 'operation' | 'query' | 'includeDeclaration'>,
    cancelled: () => boolean
  ) {
    const file = sourceFor(model)
    if (!file) {
      return
    }
    const state = useAppStore.getState()
    const version = model.getVersionId()
    const openDocuments = state.openFiles.flatMap((candidate) => {
      if (
        candidate.id === file.id ||
        candidate.worktreeId !== file.worktreeId ||
        !isLocalPython(candidate, state)
      ) {
        return []
      }
      const uri = monaco.Uri.parse(toEditorModelUri(candidate.filePath))
      const document = monaco.editor.getModel(uri)
      return document ? [{ filePath: candidate.filePath, text: document.getValue() }] : []
    })
    const stale = (): boolean =>
      cancelled() ||
      model.isDisposed() ||
      version !== model.getVersionId() ||
      sourceFor(model)?.id !== file.id
    sessions.add(file.worktreeId)
    const result = await locate({
      worktreeId: file.worktreeId,
      source: { filePath: file.filePath, text: model.getValue() },
      openDocuments,
      ...options,
      line: position.lineNumber,
      column: position.column
    }).catch(() => undefined)
    if (!result || stale()) {
      return
    }
    if (result.status !== 'ok') {
      if (result.status === 'unavailable' && !notifiedMissingServer) {
        notifiedMissingServer = true
        toast.info('Python navigation needs Pyright', {
          description: 'Install Pyright with npm install -g pyright, then restart Orca.'
        })
      }
      return
    }
    return { file, definitions: result.definitions, stale }
  }

  async function provideJumpLocations(
    model: Monaco.editor.ITextModel,
    position: Monaco.IPosition,
    token: Monaco.CancellationToken,
    operation: 'definition' | 'typeDefinition'
  ) {
    const result = await query(model, position, { operation }, () => token.isCancellationRequested)
    if (!result) {
      return
    }
    const { file } = result
    const locations: Monaco.languages.Location[] = []
    const destinations = new Map<string, PythonDefinition>()
    for (const definition of result.definitions) {
      const fileUri = monaco.Uri.parse(toEditorModelUri(definition.filePath))
      let uri = fileUri
      // Monaco also resolves the target model to underline a single Ctrl+click destination.
      if (!monaco.editor.getModel(fileUri)) {
        uri = fileUri.with({
          scheme: 'orca-python-definition',
          authority: encodeURIComponent(file.worktreeId)
        })
        const key = uri.toString()
        const previewFile = await window.api.fs
          .readFile({
            filePath: definition.filePath,
            access: definition.readOnly ? userNamedFileAccess() : undefined
          })
          .catch(() => undefined)
        if (!previewFile) {
          continue
        }
        if (result.stale()) {
          return
        }
        const existing = previews.get(key)?.model
        if (existing) {
          existing.setValue(previewFile.content)
        } else {
          if (previews.size >= 30) {
            const oldest = previews.keys().next().value
            if (oldest !== undefined) {
              previews.get(oldest)?.model.dispose()
              previews.delete(oldest)
            }
          }
          previews.set(key, {
            model: monaco.editor.createModel(previewFile.content, 'python', uri),
            worktreeId: file.worktreeId
          })
        }
      }
      destinations.set(uri.toString(), definition)
      locations.push({
        uri,
        range: new monaco.Range(
          definition.line,
          definition.column,
          definition.endLine,
          definition.endColumn
        )
      })
    }
    targets.set(model, destinations)
    return locations
  }

  monaco.languages.registerDefinitionProvider('python', {
    provideDefinition: (model, position, token) =>
      provideJumpLocations(model, position, token, 'definition')
  })
  monaco.languages.registerTypeDefinitionProvider('python', {
    provideTypeDefinition: (model, position, token) =>
      provideJumpLocations(model, position, token, 'typeDefinition')
  })

  function openLocation(
    editor: Monaco.editor.ICodeEditor,
    target: PythonDefinition,
    position?: Monaco.IRange | Monaco.IPosition
  ): boolean {
    const model = editor.getModel()
    const file = model && sourceFor(model)
    if (!model || !file) {
      return false
    }
    const origin = editor.getPosition()
    const targetRange = new monaco.Range(
      target.line,
      target.column,
      target.endLine,
      target.endColumn
    )
    const originLocation =
      origin &&
      (toEditorModelUri(target.filePath) !== model.uri.toString() ||
        !targetRange.containsPosition(origin))
        ? definitionLocation(file, origin)
        : undefined
    const destination = {
      filePath: target.filePath,
      relativePath: target.relativePath,
      worktreeId: file.worktreeId,
      runtimeEnvironmentId: null,
      language: 'python',
      readOnly: target.readOnly,
      mode: 'edit' as const
    }
    const fileId = useAppStore
      .getState()
      .openFile(destination, { suppressActiveRuntimeFallback: true, focusEditor: true })
    const lineNumber =
      position && 'startLineNumber' in position
        ? position.startLineNumber
        : (position?.lineNumber ?? target.line)
    const column =
      position && 'startColumn' in position
        ? position.startColumn
        : (position?.column ?? target.column)
    if (originLocation) {
      recordPythonDefinitionJump(
        originLocation,
        definitionLocation({ ...destination, id: fileId }, { lineNumber, column })
      )
    }
    scheduleEditorLineReveal(useAppStore.getState, target.filePath, lineNumber, column, fileId)
    return true
  }

  monaco.editor.registerEditorOpener({
    openCodeEditor(editor, resource, position) {
      const model = editor.getModel()
      const target = model && targets.get(model)?.get(resource.toString())
      return target ? openLocation(editor, target, position) : false
    }
  })
  installPythonEditorActions(monaco, {
    canNavigate: (model) => Boolean(sourceFor(model)),
    query: async (model, position, options, cancelled) =>
      (await query(model, position, options, cancelled))?.definitions ?? [],
    open: openLocation
  })
}
