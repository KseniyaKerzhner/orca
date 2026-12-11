import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'

export const ORCA_PYTHON_NAME = 'Orca Python'
export const ORCA_PYTHON_APP_ID = 'com.kseniyakerzhner.orcapython'

export function getOrcaPythonServerEntry(): string | undefined {
  if (process.platform !== 'win32' || !process.resourcesPath) {
    return undefined
  }
  const entry = join(process.resourcesPath, 'orca-python', 'langserver.index.js')
  return existsSync(entry) ? entry : undefined
}

export function isOrcaPythonEdition(): boolean {
  return (
    process.platform === 'win32' &&
    (basename(process.execPath).toLowerCase() === 'orcapython.exe' ||
      getOrcaPythonServerEntry() !== undefined)
  )
}
