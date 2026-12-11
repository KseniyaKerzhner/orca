import { addAppKeyListener } from '@/lib/keyboard/app-keyboard-router'

type PythonAction =
  | 'definition'
  | 'typeDefinition'
  | 'usages'
  | 'highlight'
  | 'structure'
  | 'symbols'
type NavigationShortcut = {
  code?: string
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
  altGraph?: boolean
}

let registered = false
let invoke: ((action: PythonAction) => boolean) | undefined

export function installPythonNavigationActions(run: (action: PythonAction) => boolean): void {
  invoke = run
  if (!registered) {
    registered = true
    addAppKeyListener('keydown', onKeyDown, { first: true })
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.getModifierState('AltGraph')
  ) {
    return
  }
  if (tryPythonNavigationShortcut(event)) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}

export function tryPythonNavigationAction(action: PythonAction): boolean {
  return invoke?.(action) ?? false
}

function tryPythonNavigationShortcut(input: NavigationShortcut): boolean {
  if (!invoke || input.metaKey || input.altGraph) {
    return false
  }
  const key = [
    input.ctrlKey ? 'Ctrl+' : '',
    input.altKey ? 'Alt+' : '',
    input.shiftKey ? 'Shift+' : '',
    input.code
  ].join('')
  const action = shortcuts.get(key)
  return action ? invoke(action) : false
}

const shortcuts = new Map<string, PythonAction>([
  ['Ctrl+KeyB', 'definition'],
  ['Ctrl+Shift+KeyB', 'typeDefinition'],
  ['Alt+F7', 'usages'],
  ['Ctrl+Alt+F7', 'usages'],
  ['Ctrl+Shift+F7', 'highlight'],
  ['Ctrl+F12', 'structure'],
  ['Ctrl+Alt+Shift+KeyN', 'symbols']
])
