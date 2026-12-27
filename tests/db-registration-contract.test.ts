// 契約守門：核決 #1（2026-12-27）「驗證成功即登記——回寫 DB＋統計 API 優先」
// 後端：/verify 成功路徑 UPDATE status='verified'（冪等，僅 pending 昇級）＋ GET /stats。
// 前端：updateRegistrationStats 在 USE_API 時打 /stats（伺服器為準），失敗回退本機 localStorage。
// E2E 隔離：verification-flow.spec.ts 不得觸碰線上 DB（route abort＋USE_API=false）。
import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'

it('後端 /verify 成功路徑回寫 status=verified（冪等：僅 pending 昇級，不覆寫中籤/綁定態）', () => {
  const main = readFileSync('parking-api/main.py', 'utf8')
  expect(main).toMatch(/UPDATE parking\.households SET status='verified'[\s\S]{0,140}AND status='pending'/)
})

it('後端提供 GET /stats（registered/total）', () => {
  const main = readFileSync('parking-api/main.py', 'utf8')
  expect(main).toContain('@app.get("/stats"')
  expect(main).toContain('"registered"')
})

it('前端統計 API 優先：USE_API 時 updateRegistrationStats 打 /stats、失敗回退本機', () => {
  const idx = readFileSync('index.html', 'utf8')
  expect(idx).toMatch(/async function updateRegistrationStats/)
  expect(idx).toMatch(/apiFetch\('\/stats'\)/)
  expect(idx).toMatch(/apiFetch\('\/stats'\)[\s\S]{0,200}registered = s\.registered/)
})

it('E2E 隔離：verification-flow 斷開 API（核決 #1 防汙染線上 DB）', () => {
  const spec = readFileSync('tests/e2e/verification-flow.spec.ts', 'utf8')
  expect(spec).toMatch(/route\(\s*\/parking-api\/\s*,\s*\(route\) => route\.abort\(\)\)/)
  expect(spec).toContain('USE_API = false')
})
