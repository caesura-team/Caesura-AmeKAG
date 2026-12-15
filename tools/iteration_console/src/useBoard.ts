import { useCallback, useEffect, useRef, useState } from 'react'
import type { Data, Save } from './model'

async function request(path: string, body?: unknown, key?: string) {
  const response = await fetch('/api/' + path, {
    cache: 'no-store',
    ...(body
      ? {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Console-Key': key || '',
          },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error || '操作失败')
  return value as Data
}

export function useBoard() {
  const [data, set] = useState<Data>()
  const [online, connected] = useState(false)
  const [error, fail] = useState('')
  const serial = useRef(0)
  const accept = useCallback((d: Data) => {
    set((old) => (!old || d.key !== old.key || d.serial >= old.serial ? d : old))
    fail('')
  }, [])
  const read = useCallback(async () => {
    const number = ++serial.current
    try {
      const value = await request('state')
      if (number === serial.current) accept(value)
    } catch {
      if (number === serial.current) fail('无法读取本机进度。请确认服务仍在运行。')
    }
  }, [accept])
  useEffect(() => {
    const stream = new EventSource('/api/events')
    stream.onmessage = () => {
      connected(true)
      void read()
    }
    stream.onerror = () => connected(false)
    void read()
    const visibility = () => {
      if (!document.hidden) void read()
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      stream.close()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [read])
  useEffect(() => {
    if (!error && online) return
    const retry = window.setInterval(() => {
      if (!document.hidden) void read()
    }, 5000)
    return () => window.clearInterval(retry)
  }, [read, online, error])
  async function refresh() {
    try {
      accept(await request('refresh', {}, data?.key))
    } catch {
      await read()
    }
  }
  const save: Save = async (id, fields, version, planHash, basis) => {
    try {
      accept(await request('update', { id, fields, version, planHash, basis }, data?.key))
    } catch (e) {
      void read()
      throw e
    }
  }
  return { data, online, error, save, refresh, read }
}
