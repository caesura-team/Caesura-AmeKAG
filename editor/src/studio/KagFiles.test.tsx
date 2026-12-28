// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NewDocument } from './NewDocument'
import { ImportNotice, RecoveryNotice } from './RecoveryNotice'
import type { StudioBridge } from './bridge'
import { scenePathForDoc } from '../lib/sceneRun'
import { sceneMatchesDoc } from '../lib/enginePosition'
import { reference } from './graph/author'

const project = {
  name:'Demo', root:'D:/Demo', sessionId:'active', projectId:'project',
  entry:'story.Ksn', documents:['story.Ksn','assets/script/雨天.Ksn'],
}

afterEach(cleanup)

it('explains why legacy conversion stopped, with a script-specific retry', () => {
  const retry = vi.fn()
  const reasons = [
    ['KSN_INVALID', '多章节作品'], ['KSN_CONFLICT', '同名剧本'],
    ['PROJECT_EXISTS', '没有覆盖文件'], ['LOCATION_CHANGED', '保存位置已变化'],
    ['TEXT_RECOVERY_REQUIRED', '未完成的保存操作'], ['PROJECT_CHANGED', '原稿或导入位置已变化'],
    ['UNKNOWN', '剧本能否读取'],
  ]
  for (const [code, detail] of reasons) {
    const view = render(<RecoveryNotice issue={{action:'import', code, message:'fixture'}}
      disabled={false} onRetry={retry} />)
    expect(screen.getByRole('alert').textContent).toContain(detail)
    fireEvent.click(screen.getByRole('button', {name:'重新选择剧本'}))
    view.unmount()
  }
  expect(retry).toHaveBeenCalledTimes(reasons.length)
})

it('keeps incomplete old drafts discoverable even if opening their folder fails', async () => {
  const revealOriginalDrafts = vi.fn(async () => ({ok:false,error:{code:'PROFILE_READ_FAILED',message:'closed'}}))
  const bridge = {revealOriginalDrafts} as unknown as StudioBridge
  const imported = {source:'D:/旧工程',draftCount:0,draftRemainder:true}
  render(<ImportNotice project={{...project,imported}} bridge={bridge}/>)
  expect(screen.getByRole('status').textContent).toContain('未完成的草稿')
  fireEvent.click(screen.getByRole('button', {name:'查看原工程草稿'}))
  expect((await screen.findByRole('alert')).textContent).toBe('无法打开草稿目录，请核对 Studio 用户配置。')
  fireEvent.click(screen.getByRole('button', {name:'关闭提示'}))
  expect(screen.queryByRole('status')).toBeNull()
})

it.each(['晴天', '晴天.Ksn', '晴天.ks', '晴天.KSN', '晴天.ks.Ksn'])('creates one canonical .Ksn extension for %s', async name => {
  const create = vi.fn(async () => {})
  const close = vi.fn()
  render(<NewDocument project={project} busy={false} create={create} close={close} />)
  fireEvent.change(screen.getByLabelText('新剧本文件名'), { target: { value: name } })
  expect(screen.getByText('assets/script/晴天.Ksn')).toBeTruthy()
  fireEvent.click(screen.getByText('创建并打开'))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(create).toHaveBeenCalledWith('assets/script/晴天.Ksn', expect.stringContaining('新的章节'))
})

it('selects the Lua extension even after a pasted KAG Neo file name', async () => {
  const create = vi.fn(async () => {})
  render(<NewDocument project={project} busy={false} create={create} close={() => {}} />)
  fireEvent.change(screen.getByLabelText('类型'), {target:{value:'lua'}})
  fireEvent.change(screen.getByLabelText('新剧本文件名'), { target: { value: '工具.Ksn' } })
  fireEvent.click(screen.getByText('创建并打开'))
  await waitFor(() => expect(create).toHaveBeenCalledWith('工具.lua', expect.stringContaining('return M')))
})

it('keeps runtime and graph references case-preserving and rejects unrelated suffixes', () => {
  const chapter = project.documents[1]
  expect(scenePathForDoc(chapter)).toBe(chapter)
  expect(scenePathForDoc('a.ks')).toBe('a.ks')
  expect(scenePathForDoc('a.Ksn.bak')).toBeNull()
  expect(sceneMatchesDoc(chapter, '雨天')).toBe(true)
  const from = { path: 'story.Ksn', label: '*start' }
  const to = { path: chapter, label: '*lake' }
  expect(reference(from, to, 'call')).toBe('雨天.Ksn::*lake')
  expect(reference(from, to, 'choice')).toBe(chapter + '::*lake')
  expect(() => reference(from, { ...to, path: chapter + '.lua' }, 'call')).toThrow()
})
