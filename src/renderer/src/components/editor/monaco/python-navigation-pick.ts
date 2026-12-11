import './python-navigation-pick-types'
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
import { IQuickInputService } from 'monaco-editor/esm/vs/platform/quickinput/common/quickInput.js'
import type { PythonDefinition } from '../../../../../shared/editor/python-definition'

type NavigationPickItem = {
  label: string
  description: string
  detail?: string
  alwaysShow?: boolean
  location: PythonDefinition
}

type NavigationPick = {
  title: string
  placeholder: string
  busy: boolean
  matchOnDescription: boolean
  items: NavigationPickItem[]
  selectedItems: readonly NavigationPickItem[]
  show(): void
  hide(): void
  dispose(): void
  onDidChangeValue(listener: (query: string) => void): void
  onDidAccept(listener: () => void): void
  onDidHide(listener: () => void): void
}

export function showPythonNavigationPick(
  mode: 'usages' | 'symbols' | 'structure' | 'definition' | 'typeDefinition',
  load: (query: string, cancelled: () => boolean) => Promise<PythonDefinition[]>,
  accept: (location: PythonDefinition) => void
): void {
  const service = StandaloneServices.get(IQuickInputService)
  if (
    typeof service !== 'object' ||
    service === null ||
    !('createQuickPick' in service) ||
    typeof service.createQuickPick !== 'function'
  ) {
    return
  }
  const quickPick: NavigationPick = service.createQuickPick()
  const presentation = {
    symbols: ['Python Symbols', 'Search for a Python symbol', 'No matching Python symbols'],
    usages: ['Python Usages', 'Filter usages', 'No usages found'],
    structure: ['Python File Structure', 'Filter symbols in this file', 'No symbols found'],
    definition: ['Python Definitions', 'Filter definitions', 'No definitions found'],
    typeDefinition: [
      'Python Type Definitions',
      'Filter type definitions',
      'No type definitions found'
    ]
  }
  const [title, placeholder, emptyMessage] = presentation[mode]
  quickPick.title = title
  quickPick.placeholder = placeholder
  quickPick.matchOnDescription = true
  let version = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function update(query: string): void {
    clearTimeout(timer)
    const request = ++version
    quickPick.items = []
    quickPick.busy = false
    if (mode === 'symbols' && !query.trim()) {
      return
    }
    quickPick.busy = true
    timer = setTimeout(
      async () => {
        const results = await load(query, () => request !== version).catch(() => [])
        if (request !== version) {
          return
        }
        quickPick.items = results.map((location) => ({
          label: location.symbol?.name ?? `Line ${location.line}, column ${location.column}`,
          description: location.relativePath,
          detail: location.symbol?.containerName,
          alwaysShow: mode === 'symbols',
          location
        }))
        quickPick.busy = false
        quickPick.placeholder = results.length ? placeholder : emptyMessage
      },
      mode === 'symbols' ? 150 : 0
    )
  }
  if (mode === 'symbols') {
    quickPick.onDidChangeValue(update)
  }
  quickPick.onDidAccept(() => {
    const chosen = quickPick.selectedItems[0]
    if (chosen) {
      quickPick.hide()
      accept(chosen.location)
    }
  })
  quickPick.onDidHide(() => {
    clearTimeout(timer)
    version += 1
    quickPick.dispose()
  })
  quickPick.show()
  if (mode !== 'symbols') {
    update('')
  }
}
