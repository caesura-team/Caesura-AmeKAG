// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SemanticIndex, type Edge } from '../../../professional/semantic-index.mjs'
import { ProjectSymbols } from './ProjectSymbols'
import type { StoryIndex } from './useStoryIndex'

afterEach(cleanup)
it('shows unsaved targets and readable incoming references, never navigating a stale result',async () => {
  const file = 'assets/script/a.ks'
  const caller = 'assets/script/b.ks'
  const text = '*top\n[jump target="a.ks::*top"]'
  const span = {token:1,cmd:'label',start:1,end:4,expected:'top',name:'top'}
  const edge:Edge = {...span,cmd:'jump',start:text.length-5,end:text.length-2,from:'*top',mode:'label',
    kind:'jump',target:'a.ks::*top',path:file}
  const view = await new SemanticIndex().sync({
    paths:[caller,file],buffers:new Map([[file,{text:'*top',revision:'1',version:1,dirty:true}]]),
    read:async () => ({text,revision:'2'}),
    parse:async (path,source) => ({schema:1,complete:true,bytes:source.length,tokens:[],issues:[],assets:[],exits:[],
      definitions:[span],edges:path === caller ? [edge] : []}),
  })
  const navigate = vi.fn()
  const check = vi.fn(async () => { throw new Error('旧结果已失效') })
  const index:StoryIndex = {view,check,supported:true,current:() => true,refresh:vi.fn(),error:undefined,progress:view.stats}
  render(<ProjectSymbols index={index} onClose={vi.fn()} onNavigate={navigate} />)
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'*top'}})
  fireEvent.click(screen.getByRole('button',{name:/\*top.*a.ks.*未保存/}))
  fireEvent.click(screen.getByRole('button',{name:/引用.*b.ks/}))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('旧结果已失效'))
  expect(check).toHaveBeenCalledWith(view,caller)
  expect(navigate).not.toHaveBeenCalled()
})
