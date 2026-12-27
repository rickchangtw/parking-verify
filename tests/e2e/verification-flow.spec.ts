// tests/e2e/verification-flow.spec.ts
// 住戶端新流程 E2E：驗證登記（不綁車牌）→ 完成導引即時登記狀態 →
// 中籤公布後另開「車牌綁定介面」綁車牌（未中籤被拒）＋ 姓名去識別化 ＋ 免責聲明。
// 走相對路徑（playwright baseURL）：本地對 127.0.0.1:3000（待發佈程式碼），
// CI 對 GitHub Pages（發佈後同流程線上覆核）。
import { test, expect } from '@playwright/test'

const USER_PAGE = '/'

// A1-05F-01 資料原碼（嵌入式 PARKING_DATA；蓋寫層 overrides 未介入時生效碼＝原碼）
const UNIT = 'A1-05F-01'
const CODE = '288389'

test.describe('機車位驗證系統 E2E（新流程：登記與綁定分離）', () => {
  test.beforeEach(async ({ page, browserName }) => {
    // WebKit 跳過：本機（macOS 26 beta）WebKit driver 滑鼠事件座標錯亂——
    // 頁面正常載入、任何 page.click 都 30s 落空（鍵盤事件正常）。
    // chromium + firefox 全綠；純斷言測試（無 click）在 webkit 仍可通過，佐證非產品缺陷。
    test.skip(browserName === 'webkit', 'WebKit mouse coords broken on macOS 26 (environment bug)')
    // 核決 #1（2026-12-27）：後端 /verify 成功會回寫 DB（status='verified'）——
    // 本 spec 測本機流程，必須斷開 API，避免 E2E 汙染線上登記資料。
    await page.route(/parking-api/, (route) => route.abort())
    await page.goto(USER_PAGE)
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await page.evaluate(() => { (window as unknown as { USE_API: boolean }).USE_API = false })
  })

  // ── ①驗證登記（車牌留空；完成即導引即時登記狀態） ──

  test('完整登記流程：戶號驗證 → 登記完成（車牌尚未綁定）→ 導引即時登記狀態', async ({ page }) => {
    await page.fill('#unit_no', UNIT)
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')

    // 新流程：無 step2 車牌輸入，直接完成（step3）
    await expect(page.locator('#step2')).toHaveCount(0)
    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#resultCard')).toContainText('登記完成')
    await expect(page.locator('#resultCard')).toContainText(UNIT)
    await expect(page.locator('#resultCard')).toContainText('尚未綁定')

    // 完成後一律導引「即時登記狀態」介面
    await expect(page.locator('#liveStatus')).toBeVisible()
    await expect(page.locator('#liveStats')).toContainText('已完成登記 1 戶')
    await expect(page.locator('#liveFlow')).toContainText(UNIT)

    // storage：驗證登記即入庫（plate 留 null、status verified）
    const entry = await page.evaluate(u => JSON.parse(localStorage.getItem('parking_bindings') || '{}')[u], UNIT)
    expect(entry.bound_at).toBeTruthy()
    expect(entry.plate).toBeNull()
  })

  test('戶號漏 F 容錯：A1-05 自動補 F 匹配 A1-05F-01 並完成登記', async ({ page }) => {
    await page.fill('#unit_no', 'A1-05')   // 漏 F
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#resultCard')).toContainText('A1-05F-01')
    await expect(page.locator('#liveStatus')).toBeVisible()
  })

  test('戶號小寫容錯：a1-05f-01 正規化為大寫並完成登記', async ({ page }) => {
    await page.fill('#unit_no', 'a1-05f-01')
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#resultCard')).toContainText('A1-05F-01')
  })

  test('簡寫格式：輸入 A1-05F → 單一匹配自動處理（新資料每樓層僅 1 戶）', async ({ page }) => {
    await page.fill('#unit_no', 'A1-05F')
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#resultCard')).toContainText('A1-05F-01')
  })

  test('錯誤驗證碼顯示錯誤（不寫入 storage）', async ({ page }) => {
    await page.fill('#unit_no', UNIT)
    await page.fill('#code', '000000')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#alert1')).toBeVisible()
    await expect(page.locator('#alert1')).toContainText('驗證碼錯誤')
    const count = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('parking_bindings') || '{}')).length)
    expect(count).toBe(0)
  })

  test('不存在戶號顯示錯誤', async ({ page }) => {
    await page.fill('#unit_no', 'Z9-99Z-01')
    await page.fill('#code', '000000')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#alert1')).toBeVisible()
    await expect(page.locator('#alert1')).toContainText('查無此戶號')
  })

  test('重複登記冪等：再次驗證同戶不覆寫既有 bound_at', async ({ page }) => {
    await page.fill('#unit_no', UNIT)
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')
    await expect(page.locator('#step3')).toBeVisible()
    const first = await page.evaluate(u => JSON.parse(localStorage.getItem('parking_bindings') || '{}')[u].bound_at, UNIT)

    await page.click('#step3 .btn-secondary') // 重新查詢
    await page.fill('#unit_no', UNIT)
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')
    await expect(page.locator('#step3')).toBeVisible()
    const second = await page.evaluate(u => JSON.parse(localStorage.getItem('parking_bindings') || '{}')[u].bound_at, UNIT)
    expect(second).toBe(first)
  })

  test('舊版已綁定資料相容：驗證後直接顯示已綁定結果', async ({ page }) => {
    await page.evaluate(unit => {
      localStorage.setItem('parking_bindings', JSON.stringify({
        [unit]: {
          name: '測試住戶',
          code: '288389',
          plate: 'XYZ-5678',
          bound_at: '2026-12-22T10:00:00.000Z'
        }
      }))
    }, UNIT)
    await page.reload()

    await page.fill('#unit_no', UNIT)
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#resultCard')).toContainText('XYZ-5678')
    await expect(page.locator('#resultCard')).toContainText('已綁定')
  })

  // ── ③去識別化：登記流水／逐戶列表不得顯示完整姓名 ──

  test('姓名去識別化：結果卡與即時狀態只顯示遮蔽姓名（林雅婷先生 → 林○○先生）', async ({ page }) => {
    await page.fill('#unit_no', UNIT)
    await page.fill('#code', CODE)
    await page.click('#step1 .btn-primary')
    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#liveStatus')).toBeVisible()

    // 結果卡：姓名遮蔽
    await expect(page.locator('#resultCard')).toContainText('林○○先生')

    // 即時狀態：流水與逐戶列表均遮蔽；完整姓名不得出現
    const live = await page.locator('#liveStatus').innerText()
    expect(live).toContain('林○○先生')
    expect(live).not.toContain('林雅婷')
    // 逐戶狀態列：598 戶全數遮蔽（抓任一已知姓名原文應為 0）
    const bodyText = await page.locator('#liveList').innerText()
    expect(bodyText).toContain('待登記')
    expect(bodyText).not.toContain('林雅婷')
  })

  // ── ②車牌綁定介面（獨立入口；中籤戶專用） ──

  test('中籤戶綁車牌：另介面驗身 → 顯示分配車位 → 綁定成功且抽籤紀錄保留', async ({ page }) => {
    // seed：A1-05F-01 已登記且已中籤（車位 123），尚未綁車牌
    await page.evaluate(unit => {
      localStorage.setItem('parking_bindings', JSON.stringify({
        [unit]: {
          name: '測試住戶',
          code: '288389',
          plate: null,
          bound_at: '2026-12-22T10:00:00.000Z',
          assigned_spots: [{ spot: 123, lottery_time: '2026-12-25T08:00:00.000Z', mode: 'official' }],
          assigned_spot: '123',
        }
      }))
    }, UNIT)
    await page.reload()

    // 獨立入口進入綁定介面
    await page.click('text=中籤戶車牌綁定入口')
    await expect(page.locator('#bindAuth')).toBeVisible()
    await expect(page.locator('#bindAuth')).toContainText('中籤戶專用')

    // 重新驗身
    await page.fill('#bind_unit', UNIT)
    await page.fill('#bind_code', CODE)
    await page.click('#bindAuth button.btn-primary')

    // 顯示分配車位與免責聲明
    await expect(page.locator('#bindPlate')).toBeVisible()
    await expect(page.locator('#bindPlateCard')).toContainText('123')
    await expect(page.locator('#bindPlateCard')).toContainText('車牌資料僅供本社區停車管理使用')

    // 綁定車牌
    await page.fill('#bind_plate', 'ABC-1234')
    await page.click('#bindPlate button.btn-primary')

    // 完成導引：step3 結果卡 + 即時狀態
    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('#resultCard')).toContainText('車牌綁定成功')
    await expect(page.locator('#resultCard')).toContainText('ABC-1234')
    await expect(page.locator('#liveStatus')).toBeVisible()

    // storage：車牌已綁定；抽籤分配紀錄（assigned_spots）完整保留
    const entry = await page.evaluate(u => JSON.parse(localStorage.getItem('parking_bindings') || '{}')[u], UNIT)
    expect(entry.plate).toBe('ABC-1234')
    expect(entry.assigned_spots).toHaveLength(1)
    expect(entry.assigned_spots[0].spot).toBe(123)
  })

  test('未中籤戶被拒：綁定介面顯示「您未中籤本回合」', async ({ page }) => {
    // seed：已登記但未中籤（無 assigned_spots）
    await page.evaluate(unit => {
      localStorage.setItem('parking_bindings', JSON.stringify({
        [unit]: {
          name: '測試住戶',
          code: '288389',
          plate: null,
          bound_at: '2026-12-22T10:00:00.000Z',
        }
      }))
    }, UNIT)
    await page.reload()

    await page.click('text=中籤戶車牌綁定入口')
    await page.fill('#bind_unit', UNIT)
    await page.fill('#bind_code', CODE)
    await page.click('#bindAuth button.btn-primary')

    await expect(page.locator('#alertB1')).toBeVisible()
    await expect(page.locator('#alertB1')).toContainText('您未中籤本回合')
    // 不應進入綁定畫面
    await expect(page.locator('#bindPlate')).not.toBeVisible()
  })

  test('綁定介面驗身失敗：錯碼顯示驗證碼錯誤', async ({ page }) => {
    await page.click('text=中籤戶車牌綁定入口')
    await page.fill('#bind_unit', UNIT)
    await page.fill('#bind_code', '000000')
    await page.click('#bindAuth button.btn-primary')

    await expect(page.locator('#alertB1')).toContainText('驗證碼錯誤')
    await expect(page.locator('#bindPlate')).not.toBeVisible()
  })

  test('綁定介面返回登記：bindBack 回步驟 1', async ({ page }) => {
    await page.click('text=中籤戶車牌綁定入口')
    await expect(page.locator('#bindAuth')).toBeVisible()
    await page.click('text=返回登記')
    await expect(page.locator('#step1')).toBeVisible()
  })

  // ── 免責聲明（單一共用常數） ──

  test('住戶端頁尾免責聲明可見（用途限定／不對外／去識別化三要點）', async ({ page }) => {
    const disclaimer = page.locator('#footerDisclaimer')
    await expect(disclaimer).toBeVisible()
    await expect(disclaimer).toContainText('僅供太陽帝國社區機車位登記與抽籤作業使用')
    await expect(disclaimer).toContainText('不對外提供')
    await expect(disclaimer).toContainText('去識別化方式顯示')
  })

  // ── 頁面基本面 ──

  test('598 戶資料完整載入（2F 全棟不列入；B6/B7 僅 9 層；B棟 26F 以上限縮；C棟 3F 公設）', async ({ page }) => {
    await expect(page.locator('text=總住戶數')).toBeVisible()
    await expect(page.locator('#totalCount')).toHaveText('598')
  })

  test('響應式設計：手機版面正常', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await expect(page.locator('h1')).toBeVisible()
    await expect(page.locator('#unit_no')).toBeVisible()
    await expect(page.locator('#code')).toBeVisible()
  })
})
