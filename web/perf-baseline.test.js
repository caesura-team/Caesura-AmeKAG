// @vitest-environment jsdom
// Round 109: WEB player (wasmoon) large-scene performance baseline.
//
// Goal: establish a Web-player performance baseline for large scenes —
// frame throughput (scheduler ticks/ms), token throughput (tokens/ms),
// and Lua-heap growth under collectgarbage — so engine/script hot-path
// changes that would regress the browser player surface detectably.
//
// Story throughput uses real Chromium/Wasmoon: jsdom's Node interval-based rAF
// has a platform-dependent timer cadence and is not a browser rendering clock.
// It retains jsdom's unavailable-audio workload through a real closed context
// passed to createPlayer's public injection point. Audio positive behavior has
// its own real-browser checks; this benchmark must not add audio-wait resumes.
// All other measurements use jsdom-headless/Wasmoon. Wall time around runScene
// includes parsing, scheduling, bridge work and final state publication.
// Throughput uses one representative warmup and the median of three runs
// in the same VM; it does not measure first-player startup. Every run still
// checks completion, frame/token counts and error events.
// Scaling uses the median of three within-pair 2000/1000 duration ratios.
// Neighboring measurements stay paired, with their execution order alternating;
// independent medians can select durations from different measurement pairs.
// bridge.js round-109 hook writes _G.__FRAME_COUNT under __PERF_TRACE so
// we can read the exact frame (tick) count — gated off on the normal path.
// Memory uses the round-101 technique: collectgarbage("collect") x3 then
// collectgarbage("count") (KB) before/after — reflects Lua-managed heap
// (tables + strings) inside wasmoon emscripten linear memory.
//
// The round-109 682 ms synthetic baseline used a separate driver without
// rollback history. The real U11 runner maintains 64 checkpoints and 2000
// read marks here; hosted Windows measured about 1533–1580 ms. Its budget
// is 2000 ms (3000 tokens / 1.5 tokens/ms), with every run checking that work.
// This is a workload-budget recalibration, not a measured engine speedup.
// Driver ticks/ms are not rendered FPS. Runs in CI; run locally via
// `cd web && npx vitest run perf-baseline.test.js`.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPlayer } from './bridge.js'
import { installCanvasHost } from './test-support/canvas-host.js'
import { createRepositoryFetch, repositoryAssetUrl } from './test-support/repository-fetch.js'
import { DomRenderer } from './dom-renderer.js'
import { execFile, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { readStoryBrowserMode, validateStoryBrowserReport } from './test-support/run-story-browser-benchmark.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const rootDir = join(here, '..')
const index = JSON.parse(readFileSync(join(here, 'scripts-index.json'), 'utf8'))
const syntheticMinFrames = 2.0
const syntheticMinTokens = 1.5

const fileFetch = createRepositoryFetch(rootDir, index)

function sourceFor(key) {
  for (const dir of ['../demo/', '../demo/tutorial/', '../demo/example_game/']) {
    const p = join(here, dir, key)
    if (existsSync(p)) return readFileSync(p, 'utf8')
  }
  return null
}

function makeSynthetic(lines) {
  let ks = ''
  for (let i = 0; i < lines; i++) {
    ks += '[ch name="Nar' + (i % 4) + '"]synthetic stress line ' + i + ' of the large scene\n[p]\n'
  }
  return ks
}

async function heapKB(player) {
  const s = await player.lua.doString(
    'collectgarbage("collect"); collectgarbage("collect"); collectgarbage("collect"); return tostring(collectgarbage("count"))'
  )
  return parseFloat(String(s))
}

async function benchmarkRun(player, src, name, expectedTokens) {
  player.core.events.length = 0
  player.core.backlog.length = 0
  player.lua.global.set('__PERF_TRACE', true)
  player.lua.global.set('__FRAME_COUNT', 0)
  const memBefore = await heapKB(player)
  const t0 = performance.now()
  const out = await player.runScene(src, name, { maxFrames: 1000000, autoClick: true })
  const t1 = performance.now()
  const frames = Number((await player.lua.global.get('__FRAME_COUNT')) || 0)
  const memAfter = await heapKB(player)
  const wall = t1 - t0
  const m = /^DONE:(\d+):(\d+)$/.exec(String(out))
  expect(m, 'scene should complete: ' + out).not.toBeNull()
  expect(frames, 'real scheduler tick count should be reported').toBeGreaterThan(100)
  expect(Number.isFinite(wall) && wall > 0, 'positive measured duration').toBe(true)
  if (expectedTokens !== undefined) {
    expect(Number(m[1])).toBe(expectedTokens)
    const history = await player.lua.doString(`
      local count=0
      for _,flags in pairs(__CTXREF.seen_scenes)do
        for _,read in pairs(flags)do if read==true then count=count+1 end end
      end
      return #__CTXREF._undoStack..':'..count
    `)
    expect(history, 'complete bounded history and read marks').toBe('64:' + (expectedTokens * 2 / 3))
  }
  expect(player.core.events.filter(event => String(event.kind).includes('error'))).toEqual([])
  return {
    out: String(out),
    wallMs: wall,
    frames,
    framesPerMs: frames / wall,
    tokens: m ? Number(m[1]) : NaN,
    tokensPerMs: m ? Number(m[1]) / wall : NaN,
    memGrowthKB: memAfter - memBefore,
  }
}

function medianRun(samples, name) {
  expect(samples).toHaveLength(3)
  const median = [...samples].sort((left, right) => left.wallMs - right.wallMs)[1]
  if (name) process.stdout.write(`[perf] ${name}: samples=${samples.map(run => run.wallMs.toFixed(1)).join(',')}ms; median=${median.wallMs.toFixed(1)}ms; tokens/ms=${median.tokensPerMs.toFixed(3)}\n`)
  return median
}

function assertThroughput(run, name, minFrames, minTokens) {
  expect(run.framesPerMs, name + ' frame throughput >= ' + minFrames).toBeGreaterThan(minFrames)
  expect(run.tokensPerMs, name + ' token throughput >= ' + minTokens).toBeGreaterThan(minTokens)
}

function medianScaleRatio(pairs, name) {
  expect(pairs).toHaveLength(3)
  const measurements = pairs.map((pair, index) => {
    const wall1000Ms = pair.small.wallMs, wall2000Ms = pair.large.wallMs
    for (const wallMs of [wall1000Ms, wall2000Ms]) {
      expect(Number.isFinite(wallMs) && wallMs > 0, 'each paired sample needs a positive finite duration')
        .toBe(true)
    }
    return { sample: index + 1, order: pair.order, wall1000Ms, wall2000Ms, ratio: wall2000Ms / wall1000Ms }
  })
  const median = measurements.map(run => run.ratio).sort((left, right) => left - right)[1]
  if (name) process.stdout.write(`[perf] ${name}: pairs=${JSON.stringify(measurements)}; medianRatio=${median}\n`)
  return median
}

function assertScaling(ratio) {
  expect(ratio, 'doubling scene size should not blow up (paired wall2000 / wall1000 < 2.5)')
    .toBeLessThan(2.5)
}

async function steadyRun(player, source, name, expectedTokens) {
  await benchmarkRun(player, source, name, expectedTokens)
  const samples = []
  for (let sample = 0; sample < 3; sample++) {
    samples.push(await benchmarkRun(player, source, name, expectedTokens))
  }
  return medianRun(samples, name)
}

describe('performance measurement statistics', () => {
  const sample = (wallMs) => ({ wallMs, framesPerMs: 4001 / wallMs, tokensPerMs: 3000 / wallMs })

  it('selects an observed median sample without changing the measurements', () => {
    const samples = [sample(1200), sample(8000), sample(1000)]
    const original = [...samples]
    const median = medianRun(samples)
    expect(median).toBe(samples[0])
    expect(samples).toEqual(original)
    expect(() => assertThroughput(median, 'synthetic statistic fixture', syntheticMinFrames, syntheticMinTokens)).not.toThrow()
  })

  it('keeps sustained slowdown failing even when one sample is fast', () => {
    for (const times of [[2100, 2200, 2300], [1000, 2200, 2300]]) {
      const median = medianRun(times.map(sample))
      expect(() => assertThroughput(median, 'synthetic statistic fixture', syntheticMinFrames, syntheticMinTokens))
        .toThrow(/frame throughput/)
    }
    const tokenLimited = medianRun([2100, 2200, 2300].map(wall => ({...sample(wall), framesPerMs:3})))
    expect(() => assertThroughput(tokenLimited, 'synthetic statistic fixture', syntheticMinFrames, syntheticMinTokens))
      .toThrow(/token throughput/)
  })

  const pair = (smallMs, largeMs) => ({ small: sample(smallMs), large: sample(largeMs) })

  it('compares neighboring measurements when sample durations drift across pairs', () => {
    const pairs = [pair(1813.7, 4311.9), pair(1279.0, 3528.1), pair(1348.1, 3180.6)]
    const ratio = medianScaleRatio(pairs)
    expect(ratio).toBeCloseTo(4311.9 / 1813.7, 12)
    expect(() => assertScaling(ratio)).not.toThrow()
    // Independently selected medians belong to different measurement pairs.
    const independentRatio = medianRun(pairs.map(run => run.large)).wallMs
      / medianRun(pairs.map(run => run.small)).wallMs
    expect(independentRatio).toBeGreaterThan(2.5)
  })

  it('preserves pair membership and never sorts or changes the original measurements', () => {
    const pairs = Object.freeze([
      pair(10, 20), pair(30, 45), pair(20, 50),
    ].map(run => Object.freeze({
      small: Object.freeze(run.small), large: Object.freeze(run.large),
    })))
    const original = JSON.stringify(pairs)
    expect(medianScaleRatio(pairs)).toBe(2)
    expect(JSON.stringify(pairs)).toBe(original)
    // Identical marginal timings with different pair membership have a different result.
    expect(medianScaleRatio([pair(10, 45), pair(30, 50), pair(20, 20)]))
      .toBeCloseTo(50 / 30, 12)
  })

  it('keeps sustained scaling regressions failing even when one pair is fast', () => {
    for (const pairs of [
      [pair(100, 260), pair(200, 560), pair(300, 900)],
      [pair(100, 100), pair(200, 560), pair(300, 900)],
      [pair(100, 200), pair(200, 500), pair(300, 900)],
    ]) {
      expect(() => assertScaling(medianScaleRatio(pairs))).toThrow(/doubling scene size/)
    }
  })

  it('rejects invalid durations in either member of any measured pair', () => {
    for (const wallMs of [NaN, Infinity, -Infinity, 0, -1, '10', null, undefined]) {
      for (const member of ['small', 'large']) {
        for (let index = 0; index < 3; index++) {
          const pairs = [pair(100, 200), pair(150, 300), pair(200, 400)]
            .map((run, i) => i === index ? { ...run, [member]: sample(wallMs) } : run)
          expect(() => medianScaleRatio(pairs)).toThrow(/positive finite duration/)
        }
      }
    }
  })
})

describe('web player performance baseline (round 109)', () => {
  let player = null, renderer = null, stage = null, restoreCanvas = null
  beforeAll(async () => {
    restoreCanvas = installCanvasHost()
    player = await createPlayer({
      scriptsBase: 'http://local/scripts/',
      fetchImpl: fileFetch,
      assetUrl: repositoryAssetUrl, audioAssetUrl: repositoryAssetUrl,
      langBase: 'http://local/assets/lang/',
      capabilities: JSON.parse(readFileSync(join(here, '../demo/caesura.project.json'), 'utf8')).capabilities,
      wasmFile: join(here, 'node_modules', 'wasmoon', 'dist', 'glue.wasm'),
    })
    stage = document.createElement('div')
    document.body.appendChild(stage)
    renderer = new DomRenderer(player.core, stage)
  }, 60000)
  afterAll(async () => {
    try { await player?.dispose() }
    finally { renderer?.destroy(); stage?.remove(); restoreCanvas?.() }
  })

  it('story.Ksn main path: frame throughput + completes clean', async () => {
    const src = sourceFor('story.Ksn')
    expect(src, 'demo/example_game/story.Ksn should exist').toBeTruthy()
    let python
    const candidates = process.env.PYTHON ? [process.env.PYTHON]
      : process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']
    for (const candidate of candidates) {
      const probe = spawnSync(candidate, ['-c', 'import sys; assert sys.version_info >= (3,10); print(sys.executable)'],
        {encoding:'utf8', windowsHide:true, timeout:5000})
      if (probe.status === 0) { python = probe.stdout.trim(); break }
    }
    expect(python, 'Existing Python process-tree owner is required').toBeTruthy()
    const {stdout} = await promisify(execFile)(python,
      ['-B', '-X', 'utf8', join(rootDir, 'tests/scripts/run_story_browser_benchmark.py'), process.execPath],
      {cwd:rootDir, windowsHide:true, timeout:105000, maxBuffer:16*1024*1024})
    const report = JSON.parse(stdout)
    const samples = validateStoryBrowserReport(report, readStoryBrowserMode())
    process.stdout.write(`[perf] real browser=${report.browserVersion}; report=${report.output}/report.json\n`)
    process.stdout.write('[perf] browser workload '+JSON.stringify({sourceManifestSha256:report.sourceManifestSha256,
      browserMode:report.browserMode,audioProfile:report.result.audioProfile,owner:report.owner,
      samples:samples.map(sample=>({out:sample.out,wallMs:sample.wallMs,frames:sample.frames,
        renderedFrames:sample.renderedFrames,tokensPerMs:sample.tokensPerMs,
        audioBefore:sample.audioBefore,audioAfter:sample.audioAfter,audioAvailable:sample.audioAvailable}))})+'\n')
    const r = medianRun(samples, 'story.Ksn')
    assertThroughput(r, 'story.Ksn', 0.8, 0.08)
  }, 120000)

  it('story.Ksn Lua heap growth stays bounded (< 1024 KB)', async () => {
    // The throughput case now owns a browser VM. Keep this shared jsdom VM's
    // heap measurement warm as before, rather than accidentally measuring boot.
    await benchmarkRun(player, sourceFor('story.Ksn'), 'story.Ksn')
    const r = await benchmarkRun(player, sourceFor('story.Ksn'), 'story.Ksn-mem')
    expect(r.memGrowthKB, 'story.Ksn heap growth < 1024 KB (got ' + r.memGrowthKB.toFixed(1) + ' KB)').toBeLessThan(1024)
  }, 120000)

  it('synthetic 1000-line scene: frame throughput + correctness (3000 tokens)', async () => {
    const r = await steadyRun(player, makeSynthetic(1000), 'synthetic1000.ks', 3000)
    assertThroughput(r, 'synthetic 1000-line with history', syntheticMinFrames, syntheticMinTokens)
  }, 120000)

  it('synthetic 1000-line Lua heap growth stays bounded (< 2048 KB)', async () => {
    const r = await benchmarkRun(player, makeSynthetic(1000), 'synthetic1000-mem.ks', 3000)
    expect(r.memGrowthKB, 'synthetic 1000-line heap growth < 2048 KB (got ' + r.memGrowthKB.toFixed(1) + ' KB)').toBeLessThan(2048)
  }, 120000)

  it('2000-line scene runs within 2.5x of the 1000-line scene (linear-ish)', async () => {
    const small = makeSynthetic(1000), large = makeSynthetic(2000)
    const smallRun = () => benchmarkRun(player, small, 'synth1000-scale.ks', 3000)
    const largeRun = () => benchmarkRun(player, large, 'synth2000-scale.ks', 6000)
    await smallRun()
    await largeRun()
    const pairs = []
    for (let sample = 0; sample < 3; sample++) {
      const smallFirst = sample % 2 === 0
      const first = await (smallFirst ? smallRun() : largeRun())
      const second = await (smallFirst ? largeRun() : smallRun())
      pairs.push({
        small: smallFirst ? first : second,
        large: smallFirst ? second : first,
        order: smallFirst ? '1000->2000' : '2000->1000',
      })
    }
    assertScaling(medianScaleRatio(pairs, 'scale 2000/1000'))
  }, 120000)

  it('wasmoon limitation observability: heap window + single-thread coroutines', async () => {
    const hk = await heapKB(player)
    expect(hk, 'collectgarbage("count") should report Lua heap in KB').toBeGreaterThan(0)
    const syncProbe = await player.lua.doString('return tostring(coroutine.running())')
    expect(syncProbe, 'scene frame loop drives coroutines cooperatively on the main thread').toBeTruthy()
  }, 60000)
})
