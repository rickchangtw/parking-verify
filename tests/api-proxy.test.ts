// tests/api-proxy.test.ts — P4.1 單元測試：assets/api-proxy.js（P3 API 代理與降級契約）
// 驗收重點：
//   ① USE_API=false（預設離線模式）→ apiFetch 一律回 null、絕不發 fetch
//   ② USE_API=true + 2xx → 回解析後的 JSON
//   ③ USE_API=true + 非 2xx（404/500）→ 回 null（降級）
//   ④ USE_API=true + 網路錯誤 / fetch 拋出 → 回 null（降級）
//   ⑤ URL 組裝正確：API_BASE + path
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
// jsdom 環境下 window 已存在；api-proxy.js 會把 apiFetch/USE_API 掛上 window
import '../assets/api-proxy.js'

const w = window as unknown as {
  USE_API: boolean
  API_BASE: string
  apiFetch: (path: string, init?: RequestInit) => Promise<unknown | null>
}

describe('api-proxy：P3 API 代理與降級契約', () => {
  beforeEach(() => {
    w.USE_API = false
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('① 預設 USE_API=true（P4.2 核決上線）：重新載入模組驗證預設值為雲端模式', async () => {
    // 以 query 變體強制重新執行模組（beforeEach 會手動覆寫，故預設值須經 fresh import 驗證）
    await import('../assets/api-proxy.js?p4-default-check')
    expect(w.USE_API).toBe(true)
  })

  it('①b 明示 USE_API=false：apiFetch 回 null 且完全不發 fetch（離線模式零外呼）', async () => {
    w.USE_API = false
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const r = await w.apiFetch('/verify')
    expect(r).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('② USE_API=true + 2xx：回傳解析後 JSON', async () => {
    w.USE_API = true
    const payload = { ok: true, unit_no: 'A1-05F-01' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => payload,
    }))
    const r = await w.apiFetch('/verify')
    expect(r).toEqual(payload)
  })

  it('③ USE_API=true + 非 2xx（500）：回 null 降級（呼叫端走 localStorage）', async () => {
    w.USE_API = true
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }))
    const r = await w.apiFetch('/verify')
    expect(r).toBeNull()
  })

  it('③-2 USE_API=true + 404：回 null 降級', async () => {
    w.USE_API = true
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 404 }))
    const r = await w.apiFetch('/verify')
    expect(r).toBeNull()
  })

  it('④ USE_API=true + 網路錯誤（fetch reject）：回 null 降級、不向外拋', async () => {
    w.USE_API = true
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')))
    await expect(w.apiFetch('/verify')).resolves.toBeNull()
  })

  it('④-2 USE_API=true + JSON 解析失敗：回 null 降級', async () => {
    w.USE_API = true
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError('bad json') },
    }))
    await expect(w.apiFetch('/verify')).resolves.toBeNull()
  })

  it('⑤ URL 組裝：API_BASE + path 原樣拼接（POST /verify）', async () => {
    w.USE_API = true
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    })
    vi.stubGlobal('fetch', fetchSpy)
    await w.apiFetch('/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unit_no: 'A1-05F-01', code: '288389' }),
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]
    expect(url).toBe('https://sun.opc4u.shop/parking-api/verify')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ unit_no: 'A1-05F-01', code: '288389' })
  })
})
