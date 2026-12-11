import { basename, join } from 'node:path'

export const ORCA_PYTHON_NAME = 'Orca Python'
export const ORCA_PYTHON_APP_ID = 'com.kseniyakerzhner.orcapython'

export function getOrcaPythonServerEntry(): string | undefined {
  return isOrcaPythonEdition()
    ? join(process.resourcesPath, 'orca-python', 'langserver.index.js')
    : undefined
}

export function isOrcaPythonEdition(): boolean {
  return (
    process.platform === 'win32' && basename(process.execPath).toLowerCase() === 'orcapython.exe'
  )
}
