import type { StudioAsset } from '../bridge'
import { SemanticIndex, type Semantics } from '../../../professional/semantic-index.mjs'

export const asset = (path:string):StudioAsset => ({path:'assets/voice/'+path,name:path.split('/').at(-1)!,kind:'voice'})
export function voiced(ids:string[]) {
  const lines = ids.map(id => '[ch name=A line_id=' + id + ' text=Hello]')
  const source = lines.join('\n')
  const data:Semantics = {schema:1,bytes:source.length,complete:true,definitions:[],exits:[],assets:[],edges:[],
    tokens:[],issues:[],cast:[]}
  let start = 0
  for (let i=0;i<lines.length;i++) {
    const end=start+lines[i].length, at=start+lines[i].indexOf(ids[i])
    const token={start,end,token:i+1,cmd:'ch'}
    data.tokens.push(token)
    data.cast!.push({...token,from:null,
      lineId:{field:'line_id',start:at,end:at+ids[i].length,expected:ids[i]},
      text:{field:'text',start:end-6,end:end-1,expected:'Hello'}})
    start=end+1
  }
  return new SemanticIndex().sync({paths:['story.Ksn'],buffers:new Map(),read:async () => ({text:source,revision:'r'}),
    parse:async () => data})
}
