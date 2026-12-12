const unsigned = process.env.CAESURA_STUDIO_UNSIGNED === '1'

const extraResources = [
  { from: process.env.CAESURA_STUDIO_PROFESSIONAL_ROOT, to: 'professional' },
  { from: process.env.CAESURA_STUDIO_ENGINE_ROOT, to: 'engine' },
  { from: process.env.CAESURA_STUDIO_PYTHON_ROOT, to: 'toolchain/python' },
]

if (process.env.CAESURA_STUDIO_NODE_ROOT) {
  extraResources.push({ from: process.env.CAESURA_STUDIO_NODE_ROOT, to: 'toolchain/node' })
  extraResources.push({ from: process.env.CAESURA_STUDIO_PTY_ROOT, to: 'studio-pty' })
}

if (process.env.CAESURA_STUDIO_WORKBENCH_ROOT) {
  extraResources.push({ from: process.env.CAESURA_STUDIO_WORKBENCH_ROOT, to: 'workbench' })
}

module.exports = {
  appId: 'dev.caesura.studio',
  productName: 'Caesura Studio',
  asar: true,
  npmRebuild: false,
  directories: { output: 'release' },
  files: ['dist/**', 'electron/**', '!electron/**/*.node-tests.cjs', '!electron/**/*.smoke.mjs'],
  extraResources,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    ...(unsigned ? { signAndEditExecutable: false } : {}),
  },
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }],
    category: 'Development',
    artifactName: 'Caesura-Studio-${version}-Linux-${arch}.${ext}',
  },
  mac: {
    target: [{ target: 'dmg', arch: ['arm64'] }],
    category: 'public.app-category.developer-tools',
    artifactName: 'Caesura-Studio-${version}-macOS-${arch}.${ext}',
    ...(unsigned ? { identity: null, hardenedRuntime: false, notarize: false } : {}),
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    artifactName: 'Caesura-Studio-${version}-Windows-${arch}.${ext}',
  },
}
