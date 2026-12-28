import { spawn, execFileSync } from 'node:child_process'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { workbenchEnvironment, workbenchExecutable } from '../editor/electron/advanced-workbench.cjs'

const [studio, resources, evidence, mode] = process.argv.slice(2)
if (!evidence || ![studio, resources, evidence].every(value => path.isAbsolute(value)) ||
    (mode && !['--restricted', '--authoring', '--kag-debug', '--kag-advanced', '--kag-visual'].includes(mode))) {
  throw new Error('Supply absolute Studio executable, resources and new evidence directory paths, optionally --restricted, --authoring, --kag-debug, --kag-advanced or --kag-visual.')
}
await mkdir(evidence)
const project = path.join(evidence, '双结局 工程')
const probe = path.join(evidence, 'probe')
const receipt = path.join(evidence, 'result.json')
await mkdir(project)
await mkdir(probe)
await writeFile(path.join(probe, 'package.json'), JSON.stringify({
  name: 'caesura-workbench-host-test', version: '0.0.1', publisher: 'caesura', engines: { vscode: '^1.84.0' },
}))
await writeFile(path.join(project, '.test-fixture'), 'Caesura workbench smoke')
await writeFile(path.join(project, 'caesura.project.json'), JSON.stringify({ name: '双结局 工程', entry: 'story.Ksn' }))
await writeFile(path.join(project, 'story.Ksn'), '*start\n[ch text="测试第一句"]\n[p]\n[jump target=*exit]\n*exit\n[end]\n')
await writeFile(path.join(project, 'check.js'),
  "const mode = process.argv[2]\nrequire('node:fs').writeFileSync(mode + '.txt', mode)\n")
if (mode === '--kag-debug') {
  await mkdir(path.join(project, 'assets/script'), { recursive: true })
  await writeFile(path.join(project, 'story.Ksn'), [
    '; 调试 🎬', '', '*start', '[set var=f.score value=1]', '[set var=lf.value value=7]', '[call target=*inner]',
    '[call target=other.Ksn]', '[ch text="点击继续"]', '[p]', '[set var=f.score value=9]', '[end]',
    '*inner', '[set var=lf.value value=42]', '[set var=f.score value=2]', '[return]',
  ].join('\r\n') + '\r\n')
  await writeFile(path.join(project, 'assets/script/other.Ksn'), '"""   """\n[set var=f.score value=3]\n[return]\n')
}
if (mode === '--kag-advanced') {
  await writeFile(path.join(project, 'story.Ksn'), [
    '*start', '[set var=f.score value=0]', '[set var=lf.value value=7]',
    '[call target=*bonus]', '[call target=*bonus]', '[call target=*bonus]',
    '[set var=f.done value=true]', '[assert exp="f.score == 99" msg="积分不符"]', '[end]',
    '*bonus', '[set var=lf.value value=42]', '[inc var=f.score by=1]', '[return]',
  ].join('\n') + '\n')
}
if (mode === '--kag-visual') {
  for (const asset of ['bg/classroom.png', 'fg/girl_uniform.png']) {
    await mkdir(path.join(project, 'assets', path.dirname(asset)), { recursive: true })
    await copyFile(new URL('../assets/' + asset, import.meta.url), path.join(project, 'assets', asset))
  }
  await writeFile(path.join(project, 'story.Ksn'), [
    '; 演出调试 🎬', '*start', '[bg storage="assets/bg/classroom.png"]',
    '[csp name="夏音" layer=3 x=360 y=72 z=3 storage="assets/fg/girl_uniform.png"]',
    '[call target=*arrival]', '[jump target=*end]', '*arrival',
    '[csl name="夏音" layer=3 x=680 y=110]', '[ch text="一起走吧。"]', '[return]',
    '*end', '[csd name="夏音" layer=3]', '[wait time=1400]', '[auto mode=on]',
    '[ch text="第一句"]', '[ch text="第二句"]', '[end]',
  ].join('\r\n') + '\r\n')
}
execFileSync('git', ['init', '--quiet', project], { windowsHide: true })

const engine = path.join(resources, 'engine')
const win = process.platform === 'win32'
const host = workbenchExecutable(path.join(resources, 'workbench'))
const driver = path.join(probe, 'host.cjs')
await copyFile(fileURLToPath(new URL('../tests/scripts/studio_workbench_host.cjs', import.meta.url)), driver)
const env = {
  ...workbenchEnvironment({
    studioExecutable: studio, studioArgs: [], engineRoot: engine,
    engineExecutable: path.join(engine, win ? 'CaesuraAmeKAG.exe' : 'CaesuraAmeKAG'),
    python: path.join(resources, 'toolchain/python', win ? 'python.exe' : 'bin/python3'),
    node: path.join(resources, 'toolchain/node', win ? 'node.exe' : 'bin/node'),
  }),
  CAESURA_TEST_PROJECT: project, CAESURA_TEST_RECEIPT: receipt,
  CAESURA_TEST_RESTRICTED: mode === '--restricted' ? '1' : '0',
  CAESURA_TEST_DEBUG: mode === '--kag-debug' ? '1' : '0',
  CAESURA_TEST_ADVANCED: mode === '--kag-advanced' ? '1' : '0',
  CAESURA_TEST_VISUAL: mode === '--kag-visual' ? '1' : '0',
  CAESURA_TEST_AUTHORING: mode === '--authoring' ? '1' : '0',
}
const application = spawn(host, [
  // This process uses a new profile and a synthetic folder created above.
  ...(mode === '--restricted' ? [] : ['--disable-workspace-trust']),
  '--user-data-dir', path.join(evidence, 'profile'), '--extensions-dir', path.join(evidence, 'extensions'),
  '--extensionDevelopmentPath=' + probe, '--extensionTestsPath=' + driver, '--skip-welcome',
  '--skip-release-notes', '--disable-updates', '--disable-telemetry', project,
], { cwd: evidence, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
let logs = ''
for (const stream of [application.stdout, application.stderr]) {
  stream.setEncoding('utf8').on('data', chunk => { logs = (logs + chunk).slice(-65536) })
}
const timer = setTimeout(() => application.kill(), 125000)
let exit
try {
  exit = await new Promise((resolve, reject) => {
    application.once('error', reject)
    application.once(mode === '--authoring' ? 'exit' : 'close', resolve)
  })
} finally {
  clearTimeout(timer)
  if (mode === '--authoring') {
    application.stdout.destroy()
    application.stderr.destroy()
  }
  await writeFile(path.join(evidence, 'workbench.log'), logs)
}
const result = JSON.parse(await readFile(receipt, 'utf8'))
console.log(result)
if (!result.passed || exit !== 0) throw new Error('Workbench host verification failed, exit ' + exit)
