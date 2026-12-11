import { realpath, stat } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { runProcess } from '@orca/process-host'

export type PythonLibraryRoot = { path: string; canonicalPath: string }

export type PythonDefinitionEnvironment = {
  interpreter: string
  sitePackages?: PythonLibraryRoot
}

async function libraryRoot(path: string): Promise<PythonLibraryRoot | undefined> {
  const canonicalPath = await realpath(path).catch(() => undefined)
  return canonicalPath && (await stat(canonicalPath).catch(() => undefined))?.isDirectory()
    ? { path, canonicalPath }
    : undefined
}

export function pythonPathWithin(root: string, filePath: string): string | undefined {
  const path = relative(root, filePath)
  return path && !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
    ? path
    : undefined
}

export async function findPythonDefinitionEnvironment(
  root: string
): Promise<PythonDefinitionEnvironment | undefined> {
  const candidates = [
    join(root, '.venv'),
    join(root, 'venv'),
    join(root, '.conda'),
    process.env.VIRTUAL_ENV,
    process.env.CONDA_PREFIX
  ]
  for (const candidate of candidates) {
    if (!candidate || !/^[a-z]:[\\/]/i.test(candidate)) {
      continue
    }
    const interpreters = [join(candidate, 'Scripts', 'python.exe'), join(candidate, 'python.exe')]
    for (const interpreter of interpreters) {
      if ((await stat(interpreter).catch(() => undefined))?.isFile()) {
        return {
          interpreter,
          sitePackages: await libraryRoot(join(candidate, 'Lib', 'site-packages'))
        }
      }
    }
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!/^[a-z]:[\\/]/i.test(dir)) {
      continue
    }
    const interpreter = join(dir, 'python.exe')
    // Windows Store aliases have no adjacent Python library and can open a store window.
    if (
      (await stat(join(dir, 'Lib')).catch(() => undefined))?.isDirectory() &&
      (await stat(interpreter).catch(() => undefined))?.isFile()
    ) {
      return { interpreter, sitePackages: await libraryRoot(join(dir, 'Lib', 'site-packages')) }
    }
  }
  return undefined
}

export async function findPythonStandardLibrary(
  interpreter: string | undefined
): Promise<PythonLibraryRoot | undefined> {
  if (!interpreter) {
    return undefined
  }
  const result = await runProcess({
    program: interpreter,
    args: ['-I', '-S', '-X', 'utf8', '-c', "import sysconfig; print(sysconfig.get_path('stdlib'))"],
    timeoutMs: 5000
  }).catch(() => undefined)
  const path = result?.stdout.trim()
  return result?.code === 0 && path && /^[a-z]:[\\/]/i.test(path) ? libraryRoot(path) : undefined
}

export async function findPythonStandardStubs(
  entry: string
): Promise<PythonLibraryRoot | undefined> {
  const root = dirname(entry)
  return (
    (await libraryRoot(join(root, 'dist', 'typeshed-fallback', 'stdlib'))) ??
    libraryRoot(join(root, 'typeshed-fallback', 'stdlib'))
  )
}

export async function resolvePythonLibraryFile(
  filePath: string,
  library: PythonLibraryRoot | undefined,
  kind: 'dependency' | 'stdlib' | 'stub'
): Promise<string | undefined> {
  if (
    !library ||
    !/\.pyi?$/i.test(filePath) ||
    (!pythonPathWithin(library.path, filePath) &&
      !pythonPathWithin(library.canonicalPath, filePath))
  ) {
    return undefined
  }
  const canonicalFile = await realpath(filePath).catch(() => undefined)
  const path = canonicalFile && pythonPathWithin(library.canonicalPath, canonicalFile)
  if (!canonicalFile || !path || !(await stat(canonicalFile).catch(() => undefined))?.isFile()) {
    return undefined
  }
  if (kind === 'stdlib' && path.split(sep).some((part) => /^(site|dist)-packages$/i.test(part))) {
    return undefined
  }
  return (kind === 'stub' ? /\.pyi$/i : /\.pyi?$/i).test(path) ? canonicalFile : undefined
}
