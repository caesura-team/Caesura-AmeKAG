const assert = require('node:assert/strict')
const test = require('node:test')
const { VisualSession } = require('./debug-visual.cjs')

test('a frozen debug capture rejects an intervening actor change and a late check from an earlier sample', async () => {
  const raw = x => JSON.stringify({scene:'story.ks',index:4,command:'ch',width:1920,height:1080,
    actors:[{layer:'front',name:'Dawn',x,y:170,z:5,visible:true,opacity:255,editable:true}]})
  let response = raw(200)
  const adapter = {files:new Map(), evaluateLua:async () => response, preview:{running() {}}}
  const view = new VisualSession({}, adapter)
  const original = await view.capture(false)
  assert.equal(await view.matches(original), true)
  response = raw(300)
  assert.equal(await view.matches(original), false)
  let release
  response = new Promise(resolve => { release = resolve })
  const prior = view.matches(original)
  response = raw(200)
  const fresh = await view.capture(false)
  release(response)
  assert.equal(await prior, false)
  assert.equal(await view.matches(fresh), true)
  view.clear()
  assert.equal(await view.matches(fresh), false)
})
