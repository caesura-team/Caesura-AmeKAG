const fs = require('node:fs')
const path = require('node:path')

// node-pty 1.1.0 ships the Darwin helper with mode 0644. Match its native
// loader's search order. Packaged Studio prepares its own separate copy.
function prepareDarwinHelper(root, arch) {
  const base = fs.realpathSync(root)
  const folder = ['build/Release', 'build/Debug', 'prebuilds/darwin-' + arch]
    .find(dir => fs.existsSync(path.join(base, dir, 'pty.node')))
  if (!folder) throw new Error('Missing macOS node-pty binary for ' + arch)
  const helper = path.join(base, folder, 'spawn-helper')
  if (fs.realpathSync(helper) !== helper) throw new Error('Unexpected macOS PTY helper link')
  const fd = fs.openSync(helper, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid macOS PTY helper')
    if ((stat.mode & 0o777) !== 0o755) fs.fchmodSync(fd, 0o755)
  } finally {
    fs.closeSync(fd)
  }
  fs.accessSync(helper, fs.constants.X_OK)
}

if (require.main === module && process.platform === 'darwin') {
  const root = path.join(__dirname, 'node_modules', 'node-pty')
  if (fs.existsSync(root)) prepareDarwinHelper(root, process.arch)
}

module.exports = { prepareDarwinHelper }
