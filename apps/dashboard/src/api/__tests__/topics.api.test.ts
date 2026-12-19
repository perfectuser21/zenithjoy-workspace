import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTopic, getPacingConfig } from '../topics.api'

afterEach(() => vi.unstubAllGlobals())
const response = (body: unknown) => ({ ok: true, json: async () => body })
const topic = { id: 'draft-1', title: 'staging fixture', status: '已拒绝' }

describe('employee Topics API', () => {
  it('uses the same-origin employee session for topics and pacing', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ success: true, data: topic }))
      .mockResolvedValueOnce(response({ success: true, data: { daily_limit: 1 } }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await createTopic({ title: topic.title })).toEqual(topic)
    expect(await getPacingConfig()).toEqual({ daily_limit: 1 })
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/content-factory/topics',
      expect.objectContaining({ credentials: 'same-origin', method: 'POST' }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/content-factory/topics/pacing/config',
      expect.objectContaining({ credentials: 'same-origin' }))
  })

  it('保留请求超时的原始异常和界面提示', async () => {
    const cause = new DOMException('canceled', 'AbortError')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(cause))
    const error = await getPacingConfig().catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).toHaveProperty('message', '请求超时（30s）')
    expect(error).toHaveProperty('cause', cause)
  })

  it('保留网络失败的原始异常和界面提示', async () => {
    const cause = new TypeError('offline')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(cause))
    const error = await getPacingConfig().catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).toHaveProperty('message', '请求失败（网络）：offline')
    expect(error).toHaveProperty('cause', cause)
  })
})
