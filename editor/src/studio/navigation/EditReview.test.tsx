// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect,afterEach,it,vi } from 'vitest'
import { SemanticIndex } from '../../../professional/semantic-index.mjs'
import { EditReview } from './EditReview'
afterEach(cleanup)
it('requires review of runtime-only locations and leaves changes unapplied on cancellation',async () => {
  const file = 'story.ks'
  const span = {start:1,end:4,expected:'one',token:1,cmd:'label',name:'one'}
  const view = await new SemanticIndex().sync({
    paths:[file],buffers:new Map(),read:async () => ({text:'*one',revision:'1'}),
    parse:async () => ({schema:1,complete:false,bytes:4,definitions:[span],edges:[],assets:[],
      tokens:[],exits:[],issues:[{...span,kind:'lua',from:null}]}),
  })
  const close = vi.fn(),apply = vi.fn()
  render(<EditReview request={{view,target:{state:'resolved',file,name:'one'}}} current={true} onClose={close} onApply={apply}/>)
  fireEvent.change(screen.getByRole('textbox'),{target:{value:'two'}})
  const accept = screen.getByRole('button',{name:'应用到文稿'}) as HTMLButtonElement
  expect(accept.disabled).toBe(true)
  expect(screen.getByText(/内嵌 Lua/)).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox'))
  expect(accept.disabled).toBe(false)
  fireEvent.click(screen.getByRole('button',{name:'取消'}))
  expect(close).toHaveBeenCalledOnce()
  expect(apply).not.toHaveBeenCalled()
})
