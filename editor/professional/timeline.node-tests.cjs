const test = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const path = require('node:path')

if (process.env.CAESURA_TEST_ENGINE) {
  const lua = path.join(process.env.CAESURA_TEST_ENGINE, 'external/lua', process.platform === 'win32' ? 'lua.exe' : 'lua')
  const outline = input => JSON.parse(execFileSync(lua, ['-E','scripts/studio_scene_outline.lua'], {
    input,encoding:'utf8',windowsHide:true,cwd:path.resolve(__dirname,'../..'),
  }))

  test('a large performance preserves the original outline within the existing codec budget', () => {
    const short = outline('[wait ms=20]\n[p]\n')
    assert.equal(short.performance[0].duration,20)
    const large = outline('[wait ms=25]\n'.repeat(3600)+'[p]\n')
    assert.equal(large.timeline.length,3601)
    assert.equal(large.timeline.at(-1).cmd,'p')
    assert.equal(large.performanceUnavailable,true)
    assert.equal(large.performance,undefined)
  })
}
