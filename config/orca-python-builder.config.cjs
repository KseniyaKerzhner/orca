const { readFileSync } = require('node:fs')
const { isAbsolute, join } = require('node:path')
const base = require('./electron-builder.config.cjs')

const pyrightRoot = process.env.ORCA_PYRIGHT_PACKAGE_DIR
if (!pyrightRoot || !isAbsolute(pyrightRoot)) {
  throw new Error('Set ORCA_PYRIGHT_PACKAGE_DIR to the absolute path of the Pyright npm package.')
}
const pyright = JSON.parse(readFileSync(join(pyrightRoot, 'package.json'), 'utf8'))
if (pyright.name !== 'pyright' || pyright.version !== '1.1.414') {
  throw new Error('The Orca Python installer requires the pyright@1.1.414 npm package.')
}

module.exports = {
  ...base,
  appId: 'com.kseniyakerzhner.orcapython',
  productName: 'Orca Python',
  extraMetadata: { ...base.extraMetadata, name: 'orca-python', productName: 'Orca Python' },
  disableAsarIntegrity: false,
  protocols: [],
  directories: { ...base.directories, output: 'dist/orca-python' },
  files: [...base.files, '!dist{,/**/*}', '!{.ai,.orca-toolchain,debug.log}{,/**/*}'],
  publish: null,
  win: {
    ...base.win,
    executableName: 'OrcaPython',
    signtoolOptions: {},
    extraResources: [
      ...base.win.extraResources,
      {
        from: pyrightRoot,
        to: 'orca-python',
        filter: ['langserver.index.js', 'dist/**/*', 'package.json', 'LICENSE*', '*NOTICE*']
      }
    ]
  },
  nsis: {
    artifactName: 'Orca-Python-${version}-windows-${arch}-setup.exe',
    shortcutName: 'Orca Python',
    uninstallDisplayName: 'Orca Python',
    runAfterFinish: false
  }
}
