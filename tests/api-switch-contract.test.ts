// tests/api-switch-contract.test.ts — P4.1 契約測試：index.html 的 P3 API 切換層
// 保證發佈的 index.html 與共用代理層「跨頁契約」不被改壞：
//   ① index.html 引用共用 assets/api-proxy.js（單一事實來源，無內聯重複實作）
//   ② verifyCode() 內含 USE_API 分支，先打 API /verify
//   ③ bindAuthVerify() 內含 USE_API 分支（車牌綁定前置身分驗證同款）
//   ④ API 命中時 registerVerified 仍在本機執行（降級契約：驗證碼明碼不出本頁）
//   ⑤ USE_API 預設 true（P4.2 核決上線，創辦人 2026-12-26 核決「USE_API=true 上線」；
//      降級契約不變：API 不可用時 apiFetch 回 null 落回本機核心）
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')
const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf-8')
const proxyJs = readFileSync(resolve(root, 'assets', 'api-proxy.js'), 'utf-8')

describe('api-switch 契約：index.html ↔ assets/api-proxy.js', () => {
  it('① index.html 引用 assets/api-proxy.js，且不再內聯定義 apiFetch', () => {
    expect(indexHtml).toContain('<script src="assets/api-proxy.js">')
    // 防回歸：共用層落地後，內聯的 function apiFetch 定義應移除（單一事實來源）
    expect(indexHtml).not.toMatch(/function\s+apiFetch\s*\(/)
  })

  it('①-2 api-proxy.js 提供 USE_API（預設 true，P4.2 核決）、API_BASE、apiFetch 三件套', () => {
    expect(proxyJs).toMatch(/USE_API\s*=\s*true/)
    expect(proxyJs).toContain('https://sun.opc4u.shop/parking-api')
    expect(proxyJs).toMatch(/apiFetch\s*=\s*async\s+function/)
  })

  it('② verifyCode() 內含 USE_API 分支並呼叫 API /verify', () => {
    // 取出 verifyCode 函數本體（從 function verifyCode 到下一個頂層 function）
    const start = indexHtml.indexOf('function verifyCode()')
    expect(start).toBeGreaterThan(-1)
    const body = indexHtml.slice(start, indexHtml.indexOf('\nfunction ', start + 10))
    expect(body).toContain('window.USE_API')
    expect(body).toContain("apiFetch('/verify'")
    expect(body).toContain('Content-Type')
    expect(body).toContain('JSON.stringify({unit_no, code})')
  })

  it('③ bindAuthVerify() 內含 USE_API 分支（車牌綁定前置驗證同款）', () => {
    const start = indexHtml.indexOf('function bindAuthVerify()')
    expect(start).toBeGreaterThan(-1)
    const body = indexHtml.slice(start, indexHtml.indexOf('\nfunction ', start + 10))
    expect(body).toContain('window.USE_API')
    expect(body).toContain("apiFetch('/verify'")
  })

  it('④ API 命中時 registerVerified 仍在本機執行（驗證碼明碼不出本頁契約）', () => {
    const start = indexHtml.indexOf('function verifyCode()')
    const body = indexHtml.slice(start, indexHtml.indexOf('\nfunction ', start + 10))
    // USE_API 分支內必須呼叫 registerVerified（登記狀態保留在本機 storage）
    const apiBranch = body.slice(body.indexOf('window.USE_API'))
    expect(apiBranch).toContain('registerVerified(unit_no, PARKING_DATA)')
  })

  it('⑤ 共用代理 USE_API 預設 true（P4.2 核決上線；降級契約不變）', () => {
    const m = proxyJs.match(/USE_API\s*=\s*(true|false)/)
    expect(m).not.toBeNull()
    expect(m![1]).toBe('true')
  })
})
