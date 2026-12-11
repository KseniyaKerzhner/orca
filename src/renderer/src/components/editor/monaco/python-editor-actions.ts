import type * as Monaco from 'monaco-editor'
import { toast } from 'sonner'
import { installPythonNavigationActions } from '@/lib/editor/python-navigation-shortcuts'
import type {
  PythonDefinition,
  PythonDefinitionRequest
} from '../../../../../shared/editor/python-definition'
import { showPythonNavigationPick } from './python-navigation-pick'

type PythonEditorNavigation = {
  canNavigate: (model: Monaco.editor.ITextModel) => boolean
  query: (
    model: Monaco.editor.ITextModel,
    position: Monaco.IPosition,
    options: Pick<PythonDefinitionRequest, 'operation' | 'query' | 'includeDeclaration'>,
    cancelled: () => boolean
  ) => Promise<PythonDefinition[]>
  open: (editor: Monaco.editor.ICodeEditor, target: PythonDefinition) => boolean
}

export function installPythonEditorActions(
  monaco: typeof Monaco,
  navigation: PythonEditorNavigation
): void {
  const range = (item: PythonDefinition) =>
    new monaco.Range(item.line, item.column, item.endLine, item.endColumn)

  monaco.languages.registerDocumentSymbolProvider('python', {
    async provideDocumentSymbols(model, token) {
      const results = await navigation.query(
        model,
        { lineNumber: 1, column: 1 },
        { operation: 'documentSymbol' },
        () => token.isCancellationRequested
      )
      return results.flatMap((item) =>
        item.symbol
          ? [
              {
                name: item.symbol.name,
                detail: item.symbol.containerName ?? '',
                kind: item.symbol.kind - 1,
                tags: [],
                range: range(item),
                selectionRange: range(item)
              }
            ]
          : []
      )
    }
  })

  const highlights = new WeakMap<
    Monaco.editor.ICodeEditor,
    Monaco.editor.IEditorDecorationsCollection
  >()
  installPythonNavigationActions((action) => {
    const editor = monaco.editor.getEditors().find((candidate) => candidate.hasTextFocus())
    const model = editor?.getModel()
    const position = editor?.getPosition()
    if (!editor || !model || !position || !navigation.canNavigate(model)) {
      return false
    }
    if (action === 'usages' || action === 'symbols' || action === 'structure') {
      showPythonNavigationPick(
        action,
        (query, cancelled) =>
          navigation.query(
            model,
            position,
            {
              operation:
                action === 'usages'
                  ? 'references'
                  : action === 'symbols'
                    ? 'workspaceSymbol'
                    : 'documentSymbol',
              query,
              includeDeclaration: false
            },
            cancelled
          ),
        (item) => {
          navigation.open(editor, item)
        }
      )
    } else {
      const operation = action === 'highlight' ? 'documentHighlight' : action
      void navigation
        .query(model, position, { operation }, () => !editor.hasTextFocus())
        .then((items) => {
          if (editor.getModel() !== model || !editor.hasTextFocus()) {
            return
          }
          if (action === 'highlight') {
            let decorations = highlights.get(editor)
            if (!decorations) {
              decorations = editor.createDecorationsCollection()
              highlights.set(editor, decorations)
              const collection = decorations
              editor.onKeyDown((event) => {
                if (event.keyCode === monaco.KeyCode.Escape) {
                  collection.clear()
                }
              })
            }
            decorations.set(
              items.map((item) => ({
                range: range(item),
                options: {
                  className:
                    item.highlightKind === 3
                      ? 'wordHighlightStrong python-usage-highlight'
                      : 'wordHighlight python-usage-highlight'
                }
              }))
            )
          } else if (items.length === 1) {
            navigation.open(editor, items[0])
          } else if (items.length > 1) {
            showPythonNavigationPick(
              action,
              async () => items,
              (item) => {
                navigation.open(editor, item)
              }
            )
          } else {
            toast.info(
              action === 'definition'
                ? 'No Python definition found'
                : 'No Python type definition found'
            )
          }
        })
    }
    return true
  })
}
