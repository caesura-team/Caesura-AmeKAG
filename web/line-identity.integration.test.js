// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPlayer } from './bridge.js'
import { createRepositoryFetch } from './test-support/repository-fetch.js'

it('keeps stable repeats and re-localizes earlier sessions without changing their FIFO order', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)),'..')
  const index = JSON.parse(readFileSync(join(root,'web/scripts-index.json'),'utf8'))
  const read = createRepositoryFetch(root,index)
  const player = await createPlayer({
    scriptsBase:'http://local/scripts/', wasmFile:join(root,'web/node_modules/wasmoon/dist/glue.wasm'),
    fetchImpl:async (url,options) => {
      const name = new URL(url).pathname
      if (name === '/assets/lang/ja.lua') {
        return new Response('return {lines={["@line:ln_a"]="帰る",["@line:ln_b"]="ただいま"}}')
      }
      if (name === '/assets/lang/en.lua') {
        return new Response('return {lines={["@line:ln_a"]="Back",["@line:ln_b"]="Welcome"}}')
      }
      return read(url,options)
    },
  })
  try {
    const src = '[ch name=K line_id=ln_a text="Return"][p]\n[ch name=K line_id=ln_b text="Return"][p][end]'
    await player.setLanguage('zh')
    await player.runScene(src,'a.ks',{autoClick:true})
    const shown = () => player.core.backlog.map(row => row.text)
    expect(shown()).toEqual(['[K]Return','[K]Return'])
    await player.setLanguage('ja')
    expect(shown()).toEqual(['[K]帰る','[K]ただいま'])
    await player.runScene('[ch name=K line_id=ln_b text="Return"][p][end]','b.ks',{autoClick:true})
    await player.setLanguage('en')
    expect(shown()).toEqual(['[K]Back','[K]Welcome','[K]Welcome'])
  } finally { await player.dispose() }
})
