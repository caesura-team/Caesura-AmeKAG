const extraResources = [
  { from: process.env.CAESURA_STUDIO_ENGINE_ROOT, to: 'engine' },
  { from: process.env.CAESURA_STUDIO_PYTHON_ROOT, to: 'toolchain/python' },
]

if (process.env.CAESURA_STUDIO_NODE_ROOT) {
  extraResources.push({ from: process.env.CAESURA_STUDIO_NODE_ROOT, to: 'toolchain/node' })
}

module.exports = {
  appId: 'dev.caesura.studio',
  productName: 'Caesura Studio',
  asar: true,
  npmRebuild: false,
  directories: { output: 'release' },
  files: ['dist/**', 'electron/**', '!electron/**/*.node-tests.cjs', '!electron/**/*.smoke.mjs'],
  extraResources,
  win: { target: [{ target: 'nsis', arch: ['x64'] }] },
  nsis: {
    oneClick: true,
    perMachine: false,
    artifactName: 'Caesura-Studio-${version}-Windows-${arch}.${ext}',
  },
}
