const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {reviewHandoff} = require('./handoff.cjs')
const sha256 = text => createHash('sha256').update(text).digest('hex')

function example() {
  const doc={path:'story.ks',sha256:sha256('chapter')}
  const asset={path:'assets/fg/海.png',sha256:sha256('pixel'),references:2,origin:'original',credit:'自绘',license:'已获许可'}
  const report={schema:1,entry:doc.path,source:'saved-project',head:null,status:'inventory-complete',documents:[doc],assets:[asset],issues:[]}
  const projects={
    writable:async () => ({workspace:{documents:['story.ks'],entry:'story.ks'}}),
    read:async () => ({...doc,revision:doc.sha256}),
    readAsset:async () => ({bytes:Buffer.from('pixel').toString('base64'),revision:'r',size:5}),
  }
  return {report,doc,asset,projects}
}

test('handoff includes only checked relative paths, hashes and explicit credits',async () => {
  const {report,doc,asset,projects}=example()
  const verified=await reviewHandoff(projects,'s',report)
  assert.deepEqual(JSON.parse(verified),report)
  for (const edited of [
    {...report,documents:[{...doc,text:'private'}]}, {...report,assets:[{...asset,path:'../outside.png'}]},
    {...report,assets:[{...asset,origin:'unreviewed'}]}, {...report,documents:[doc,doc]},
    {...report,source:'live-text'}, {...report,head:'private'}, {...report,assets:[{...asset,license:'x'.repeat(2097152)}]},
  ]) await assert.rejects(reviewHandoff(projects,'s',edited),{code:'INVALID_HANDOFF'})
})
test('an intervening script or image edit invalidates the visible handoff',async () => {
  const {report,projects}=example()
  projects.readAsset=async () => ({bytes:Buffer.from('other').toString('base64'),size:5,revision:'r'})
  await assert.rejects(reviewHandoff(projects,'s',report),{code:'STALE_SOURCE'})
  projects.read=async () => ({path:'story.ks',revision:sha256('new')})
  await assert.rejects(reviewHandoff(projects,'s',{...report,assets:[]}),{code:'STALE_SOURCE'})
})
