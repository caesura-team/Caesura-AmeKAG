const unsigned = process.env.CAESURA_STUDIO_UNSIGNED === '1'

const extraResources = [
  { from: process.env.CAESURA_STUDIO_PROFESSIONAL_ROOT, to: 'professional' },
  { from: process.env.CAESURA_STUDIO_ENGINE_ROOT, to: 'engine' },
  { from: process.env.CAESURA_STUDIO_PYTHON_ROOT, to: 'toolchain/python' },
]

if (!process.env.CAESURA_STUDIO_NODE_ROOT) {
  // Vite still emits its optional terminal chunks for a minimal native-only build.
  extraResources.push({ from: 'node_modules/@xterm/xterm/LICENSE', to: 'licenses/xterm.txt' },
    { from: 'node_modules/@xterm/addon-fit/LICENSE', to: 'licenses/xterm-addon-fit.txt' })
}

if (process.env.CAESURA_STUDIO_NODE_ROOT) {
  extraResources.push({ from: process.env.CAESURA_STUDIO_NODE_ROOT, to: 'toolchain/node' })
  extraResources.push({ from: process.env.CAESURA_STUDIO_PTY_ROOT, to: 'studio-pty' })
}

if (process.env.CAESURA_STUDIO_WORKBENCH_ROOT) {
  extraResources.push({ from: process.env.CAESURA_STUDIO_WORKBENCH_ROOT, to: 'workbench' })
}

if (process.env.CAESURA_STUDIO_PLAYER_ROOT) {
  extraResources.push({ from: process.env.CAESURA_STUDIO_PLAYER_ROOT, to: 'toolchain/player' })
}

module.exports = {
  appId: 'dev.caesura.studio',
  productName: 'Caesura Studio',
  icon: 'public/studio-icon.png',
  asar: true,
  npmRebuild: false,
  directories: { output: 'release' },
  // Vite embeds Monaco in dist. Keep its licenses and third-party notices
  // without repackaging a second editor or its unbundled source maps.
  files: ['dist/**', 'electron/**', '!electron/**/*.node-tests.cjs', '!electron/**/*.smoke.mjs',
    '!node_modules/monaco-editor/{min,dev,esm}/**/*', '!node_modules/**/*.map'],
  extraResources,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    ...(unsigned ? { signExecutable: false } : {}),
  },
  linux: {
    target: [{ target: 'AppImage', arch: ['x64'] }],
    category: 'Development',
    syncDesktopName: true,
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
    deleteAppDataOnUninstall: false,
    artifactName: 'Caesura-Studio-${version}-Windows-${arch}.${ext}',
  },
}
