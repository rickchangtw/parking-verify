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

// ── 核決 #3（2026-12-27）：抽籤資格＝DB 已登記（A/B/C 合併同抽）；中籤結果落 DB；剩餘車位下一場次 ──

it('後端提供 GET /registrations（DB verified 為抽籤池）', () => {
  const main = readFileSync('parking-api/main.py', 'utf8')
  expect(main).toContain('@app.get("/registrations"')
  expect(main).toMatch(/WHERE status='verified'/)
})

it('後端提供 POST /lottery/assign（spot 唯一性＋狀態防護＋冪等）', () => {
  const main = readFileSync('parking-api/main.py', 'utf8')
  expect(main).toContain('@app.post("/lottery/assign"')
  expect(main).toMatch(/超出 1~486/) // spot 範圍防護
  expect(main).toMatch(/車位已配給/) // 跨戶唯一防護
  expect(main).toMatch(/非 verified/) // 戶狀態防護
  expect(main).toMatch(/已中籤（冪等）/)
})

it('admin 抽籤：正式模式同步 API 登記池＋結果上傳 DB；彩排不打 API', () => {
  const logic = readFileSync('admin/assets/admin-logic.js', 'utf8')
  expect(logic).toMatch(/async function runLottery/)
  expect(logic).toMatch(/window\.apiFetch\('\/registrations'\)/)
  expect(logic).toMatch(/\/lottery\/assign/)
  expect(logic).toMatch(/!isTest && window\.apiFetch/) // test 模式跳過 API
})

it('admin 頁載入 api-proxy.js（API 優先、失敗自動降級本機）', () => {
  const html = readFileSync('admin/admin.html', 'utf8')
  expect(html).toContain('../assets/api-proxy.js')
})

it('E2E 隔離：admin 抽籤 specs 斷開 API（防汙染線上 DB）', () => {
  for (const f of ['tests/e2e/admin-flow.spec.ts', 'tests/e2e/test-lottery-rehearsal.spec.ts']) {
    expect(readFileSync(f, 'utf8')).toMatch(/route\(\s*\/parking-api\/\s*,\s*\(route\) => route\.abort\(\)\)/)
  }
})
