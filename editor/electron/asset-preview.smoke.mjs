import assert from 'node:assert/strict'
import { appendFile, copyFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function prepareMediaFixture(project) {
  const image = 'assets/bg/春の背景.png'
  const audio = 'assets/bgm/曲子 #1.wav'
  const waveFile = path.join(project, audio)
  await Promise.all([mkdir(path.join(project, 'assets/bg'), { recursive: true }),
    mkdir(path.join(project, 'assets/bgm'), { recursive: true })])
  await copyFile(new URL('../../assets/bg/classroom.png', import.meta.url), path.join(project, image))

  // Five seconds of mono PCM. It exceeds one native asset read so the
  // browser test exercises the chunked protocol on a real decodable file.
  const sampleRate = 44100
  const samples = sampleRate * 5
  const wave = Buffer.alloc(44 + samples * 2)
  wave.write('RIFF', 0)
  wave.writeUInt32LE(wave.length - 8, 4)
  wave.write('WAVEfmt ', 8)
  wave.writeUInt32LE(16, 16)
  wave.writeUInt16LE(1, 20)
  wave.writeUInt16LE(1, 22)
  wave.writeUInt32LE(sampleRate, 24)
  wave.writeUInt32LE(sampleRate * 2, 28)
  wave.writeUInt16LE(2, 32)
  wave.writeUInt16LE(16, 34)
  wave.write('data', 36)
  wave.writeUInt32LE(samples * 2, 40)
  for (let index = 0; index < samples; ++index) {
    wave.writeInt16LE(Math.round(4000 * Math.sin(index * 440 * 2 * Math.PI / sampleRate)), 44 + index * 2)
  }
  await writeFile(waveFile, wave)
  return { image, audio, waveFile }
}

export async function verifyMediaFixture({ call, evaluate }, fixture, until) {
  async function choose(selector, value) {
    await until(() => evaluate(`(() => {
      const select = document.querySelector(${JSON.stringify(selector)})
      if (!select || !Array.from(select.options).some(option => option.value === ${JSON.stringify(value)})) return false
      select.value = ${JSON.stringify(value)}
      select.dispatchEvent(new Event("change", { bubbles: true }))
      return true
    })()`), 'asset option ' + value)
  }

  const assets = '.studio-composer select[name=asset]'
  const action = '.studio-composer > label select'
  await choose(action, 'bg')
  await choose(assets, fixture.image)
  const imageUrl = await until(() => evaluate(`(() => {
    const image = document.querySelector(".studio-composer img")
    return image?.naturalWidth ? image.src : null
  })()`), 'decoded background image')

  await choose(action, 'bgm')
  await choose(assets, fixture.audio)
  const audioUrl = await until(() => evaluate('document.querySelector(".studio-composer audio")?.src'),
    'audio player')
  assert.ok(audioUrl.endsWith('%231.wav'))
  const playback = await call('Runtime.evaluate', {
    expression: `(() => {
      const audio = document.querySelector(".studio-composer audio")
      audio.volume = 0
      return audio.play()
    })()`,
    awaitPromise: true, userGesture: true,
  })
  assert.equal(playback.exceptionDetails, undefined, 'the browser can start audio playback')
  await until(() => evaluate('document.querySelector(".studio-composer audio").currentTime > 0.05'), 'audio time advancing')
  await evaluate('document.querySelector(".studio-composer audio").currentTime = 3')
  await until(() => evaluate('document.querySelector(".studio-composer audio").currentTime > 3.04'), 'audio playing after seek')
  assert.equal(await evaluate('document.querySelector(".studio-composer audio").duration'), 5)
  await evaluate('document.querySelector(".studio-composer audio").pause()')

  const url = JSON.stringify(audioUrl)
  const response = await evaluate(`fetch(${url}, { headers: { Range: "bytes=2-49" } })
    .then(async response => [response.status, (await response.arrayBuffer()).byteLength])`)
  assert.deepEqual(response, [206, 48])
  await appendFile(fixture.waveFile, Buffer.from([0]))
  assert.equal(await evaluate(`fetch(${url}).then(response => response.status)`), 409)

  const initial = await evaluate('window.caesuraStudio.initialProject()')
  assert.equal(initial.ok, true)
  const session = JSON.stringify(initial.value.sessionId)
  assert.equal((await evaluate(`window.caesuraStudio.closeProject(${session})`)).ok, true)
  assert.equal(await evaluate(`fetch(${JSON.stringify(imageUrl)}).then(response => response.status)`), 404)
}
