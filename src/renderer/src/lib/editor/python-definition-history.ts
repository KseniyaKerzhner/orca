import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'

type DefinitionFile = {
  id: string
  filePath: string
  relativePath: string
  worktreeId: string
  readOnly?: boolean
}

type DefinitionLocation = DefinitionFile & {
  groupId?: string
  line: number
  column: number
}
type DefinitionJump = { origin: DefinitionLocation; destination: DefinitionLocation }
type Direction = 'back' | 'forward'

const past: DefinitionJump[] = []
let future: DefinitionJump[] = []
const MAX_DEFINITION_JUMPS = 100

export function definitionLocation(
  file: DefinitionFile,
  position: { lineNumber: number; column: number }
): DefinitionLocation {
  return {
    id: file.id,
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: file.worktreeId,
    readOnly: file.readOnly,
    groupId: useAppStore.getState().activeGroupIdByWorktree[file.worktreeId],
    line: position.lineNumber,
    column: position.column
  }
}

export function recordPythonDefinitionJump(
  origin: DefinitionLocation,
  destination: DefinitionLocation
): void {
  future = future.filter((jump) => jump.origin.worktreeId !== origin.worktreeId)
  past.push({ origin, destination })
  if (past.length + future.length > MAX_DEFINITION_JUMPS) {
    past.shift()
  }
}

function navigateDefinitionHistory(direction: Direction): boolean {
  const state = useAppStore.getState()
  const worktreeId = state.activeWorktreeId
  const from = direction === 'back' ? past : future
  const to = direction === 'back' ? future : past
  if (!worktreeId || !from.length || !document.activeElement?.closest('.monaco-editor')) {
    return false
  }
  const index = from.findLastIndex((jump) => jump.origin.worktreeId === worktreeId)
  if (index === -1) {
    return false
  }
  const jump = from[index]
  const location = direction === 'back' ? jump.origin : jump.destination
  const originalTab = state.openFiles.find(
    (file) => file.id === location.id && file.worktreeId === worktreeId
  )
  const filePath = originalTab?.filePath ?? location.filePath
  const groupId = state.groupsByWorktree[worktreeId]?.find(
    (group) => group.id === location.groupId
  )?.id
  const fileId = state.openFile(
    {
      filePath,
      relativePath: originalTab?.relativePath ?? location.relativePath,
      worktreeId,
      runtimeEnvironmentId: null,
      language: 'python',
      readOnly: location.readOnly,
      mode: 'edit'
    },
    { suppressActiveRuntimeFallback: true, targetGroupId: groupId, focusEditor: true }
  )
  from.splice(index, 1)
  to.push(jump)
  scheduleEditorLineReveal(useAppStore.getState, filePath, location.line, location.column, fileId)
  return true
}

export function navigateHistory(direction: Direction, allowEditorHistory: boolean): void {
  if (allowEditorHistory && navigateDefinitionHistory(direction)) {
    return
  }
  const state = useAppStore.getState()
  if (direction === 'back') {
    state.goBackWorktree()
  } else {
    state.goForwardWorktree()
  }
}
