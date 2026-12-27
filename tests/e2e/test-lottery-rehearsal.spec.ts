// 抽籤彩排端到端（重構後）E2E 測試
//
// 覆蓋範圍（重構後新流程：驗證 → 綁定 → 正式抽籤 → 預覽產出）：
//   1) 端到端彩排：逐戶 ParkingCore.verifyCode → bindPlate → 正式 runLottery({mode:'test'})
//      → publishLotteryToDiscourse 預覽 + .md 下載
//   2) 失敗路徑：錯碼住戶被跳過並在報告列明
//   3) 多回合：已分配歷史（seed test_mode + assigned_spots）不重複
//   4) 排除清單共用：手動排除 400,401 → 可用 470、分配避開
//
// 陷阱（詳 tests/README.md 與 admin-flow.spec.ts 檔頭）：
//   - runTestLottery 不經 confirm，報告在 #testResultArea；toast 在 .toast-container
//   - 每第 10 戶（idx 9,19,...）注入錯誤驗證碼 FAKE-<生效碼> → count=12 時固定 11 成功 1 失敗
//   - ParkingCore.bindPlate 格式化車牌（去連字號）→ TEST-0001 存為 TEST0001
//   - 彩排綁定標記 test_mode；clearTestData 依此清除（不變）

import { test, expect, Page } from '@playwright/test'

test.beforeEach(({ browserName }) => {
  test.skip(browserName === 'webkit', 'WebKit mouse coords broken on macOS 26 (upstream bug)')
})

const ADMIN_PAGE = '/admin/admin.html'
const FIXED_EXCLUDED = [335, 336, 337, 338, 339, 340, 341, 342, 33, 34, 35, 36, 37, 109]

async function gotoAdminAsAuthed(page: Page): Promise<void> {
  // 核決 #3（2026-12-27）：admin 抽籤會打 /registrations／/lottery/assign——E2E 斷開 API 防汙染線上 DB
  await page.route(/parking-api/, (route) => route.abort())
  await page.addInitScript(() => {
    sessionStorage.setItem('admin_auth', 'true')
    sessionStorage.setItem('admin_login_time', Date.now().toString())
  })
  await page.goto(ADMIN_PAGE)
}

async function openSettingsAndRunRehearsal(page: Page, count: string): Promise<void> {
  await page.click('.tab-btn[data-tab="settings"]')
  await page.fill('#testUserCount', count)
  await page.click('#runTestLotteryBtn')
}

test.describe('抽籤彩排端到端（重構後）', () => {
  test('端到端彩排：驗證→綁定→正式抽籤→審計→預覽＋下載', async ({ page }) => {
    await gotoAdminAsAuthed(page)
    await openSettingsAndRunRehearsal(page, '12')

    // 報告：12 戶模擬 → 11 驗證成功綁定、1 失敗（idx 9 注入錯碼）
    await expect(page.locator('#testResultArea')).toContainText('驗證成功並綁定：11 戶')
    await expect(page.locator('#testResultArea')).toContainText('驗證失敗（錯碼跳過）：1 戶')
    await expect(page.locator('#testResultArea')).toContainText('FAKE-')
    await expect(page.locator('#testResultArea')).toContainText('車位唯一檢查：通過')
    await expect(page.locator('#testResultArea')).toContainText('✅ 彩排完成')
    // 不彈正式結果 Modal（測試模式抑制）
    await expect(page.locator('#lotteryModal')).not.toBeVisible()

    // storage：11 筆 test_mode 綁定（失敗戶完全無記錄），各 1 筆 assigned_spots(mode=test)
    const state = await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('parking_bindings') || '{}')
      const entries = Object.entries(s).map(([unit, v]) => ({ unit, ...(v as Record<string, unknown>) }))
      const testUnits = entries.filter(e => e.test_mode)
      return {
        total: entries.length,
        testCount: testUnits.length,
        allSingleAssigned: testUnits.every(e => Array.isArray(e.assigned_spots) && e.assigned_spots.length === 1),
        assignmentModes: testUnits.flatMap(e => (e.assigned_spots as Array<{ mode: string }>).map(a => a.mode)),
        plates: testUnits.map(e => e.plate as string),
      }
    })
    expect(state.total).toBe(11)
    expect(state.testCount).toBe(11)
    expect(state.allSingleAssigned).toBe(true)
    expect(new Set(state.assignmentModes)).toEqual(new Set(['test']))
    expect(state.plates.every(p => /^TEST\d{4}$/.test(p))).toBe(true) // 正式格式化去連字號

    // 審計：綁定段（admin_test + test_rehearsal）＋ 抽籤段（admin_test + test_simulation）
    const audits = await page.evaluate(() => JSON.parse(localStorage.getItem('parking_audit_log') || '[]'))
    const bound = audits.find((e: { type: string; operator: string }) => e.type === 'plate_bound' && e.operator === 'admin_test')
    expect(bound).toBeTruthy()
    expect(bound.metadata.mode).toBe('test_rehearsal')
    expect(bound.metadata.verified_count).toBe(11)
    expect(bound.metadata.failed_count).toBe(1)
    const lr = audits.find((e: { type: string; operator: string }) => e.type === 'lottery_run' && e.operator === 'admin_test')
    expect(lr).toBeTruthy()
    expect(lr.metadata.count).toBe(11)

    // 預覽區 + 模擬聲明 + 表頭
    await expect(page.locator('#testPreviewArea')).toBeVisible()
    await expect(page.locator('#testPreviewOutput')).toContainText('模擬預覽')
    await expect(page.locator('#testPreviewOutput')).toContainText('| 戶號 | 姓名 | 車牌 | 分配車位 |')

    // 下載 .md：攔截 download 事件驗證檔名與內容
    const downloadPromise = page.waitForEvent('download')
    await page.click('#downloadTestPreviewBtn')
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/^lottery_preview_test_\d{4}-\d{2}-\d{2}\.md$/)
    const path = await download.path()
    const fs = await import('fs')
    const md = fs.readFileSync(path!, 'utf-8')
    expect(md).toContain('模擬預覽')
    expect(md).toContain('| 戶號 | 姓名 | 車牌 | 分配車位 |')
  })

  test('失敗路徑：錯碼住戶被跳過並列明（無綁定、無分配、審計記錄）', async ({ page }) => {
    await gotoAdminAsAuthed(page)
    await openSettingsAndRunRehearsal(page, '10')

    // 9 成功、1 失敗
    await expect(page.locator('#testResultArea')).toContainText('驗證成功並綁定：9 戶')
    await expect(page.locator('#testResultArea')).toContainText('驗證失敗（錯碼跳過）：1 戶')

    // 從報告抓出失敗戶號（列明格式：UNIT：預期 XXX → 輸入 FAKE-XXX（驗證碼錯誤）→ 跳過）
    const report = await page.locator('#testResultOutput').textContent()
    const failedLine = (report || '').split('\n').find(l => l.includes('FAKE-'))
    expect(failedLine).toBeTruthy()
    const failedUnit = failedLine!.trim().split('：')[0]

    // 失敗戶不得出現在 storage（無綁定 → 無抽籤資格）
    const hasUnit = await page.evaluate(u => u in (JSON.parse(localStorage.getItem('parking_bindings') || '{}')), failedUnit)
    expect(hasUnit).toBe(false)

    // 分配筆數 = 9（失敗戶沒有參與抽籤）
    const spotCount = await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('parking_bindings') || '{}')
      return Object.values(s as Record<string, { assigned_spots?: unknown[] }>).reduce((n, v) => n + (v.assigned_spots?.length || 0), 0)
    })
    expect(spotCount).toBe(9)
  })

  test('多回合：歷史分配（test_mode + assigned_spots）不重複，審計排除數正確', async ({ page }) => {
    // seed 3 戶歷史：test_mode 綁定 + 上一回合已分配車位 50/51/52
    const bindings: Record<string, Record<string, unknown>> = {}
    for (const [i, unit] of ['A1-01F-01', 'A2-01F-01', 'A3-01F-01'].entries()) {
      bindings[unit] = {
        plate: `SEED-00${i + 1}`,
        name: '種子戶',
        code: '000000',
        bound_at: new Date().toISOString(),
        test_mode: true,
        assigned_spots: [{ spot: 50 + i, lottery_time: new Date().toISOString(), mode: 'test' }],
      }
    }
    await page.addInitScript(data => {
      localStorage.setItem('parking_bindings', JSON.stringify(data))
    }, bindings)
    await gotoAdminAsAuthed(page)
    await openSettingsAndRunRehearsal(page, '12')

    // 彩排 11 新戶 + 3 種子戶 = 14 戶參與；3 筆歷史保留
    const state = await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('parking_bindings') || '{}')
      const all: number[] = []
      for (const v of Object.values(s as Record<string, { assigned_spots?: Array<{ spot: number }> }>)) {
        for (const a of v.assigned_spots || []) all.push(a.spot)
      }
      return { total: all.length, unique: new Set(all).size }
    })
    expect(state.total).toBe(17) // 14 筆新分配（3 種子戶也在本回合獲新位）+ 3 筆歷史
    expect(state.unique).toBe(17) // 全庫唯一 → 歷史車位未被重發

    // 審計：本回合 count=14、previously_assigned_count=3、
    // available = 486 - 14(固定排除) - 3(歷史已分配) = 469
    const audits = await page.evaluate(() => JSON.parse(localStorage.getItem('parking_audit_log') || '[]'))
    const lr = audits.find((e: { type: string; operator: string }) => e.type === 'lottery_run' && e.operator === 'admin_test')
    expect(lr).toBeTruthy()
    expect(lr.metadata.count).toBe(14)
    expect(lr.metadata.previously_assigned_count).toBe(3)
    expect(lr.metadata.available_after_exclusion).toBe(469)
  })

  test('排除清單共用：手動排除 400,401 → 可用 470、分配避開排除清單', async ({ page }) => {
    await gotoAdminAsAuthed(page)

    // 走 UI 設定排除清單（與正式抽籤同一份 storage 鍵）
    await page.click('.tab-btn[data-tab="settings"]')
    await page.fill('#excludedSpotsInput', '400, 401')
    await page.click('#manageExcludedSpotsBtn')

    await page.fill('#testUserCount', '12')
    await page.click('#runTestLotteryBtn')

    // 報告從審計讀回：可用 = 486 - (14 固定 + 2 手動) = 470
    await expect(page.locator('#testResultArea')).toContainText('可用車位數：470 (486 - 16 排除)')

    // 分配不落在固定排除清單也不落在手動排除
    const spots = await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('parking_bindings') || '{}')
      const all: number[] = []
      for (const v of Object.values(s as Record<string, { assigned_spots?: Array<{ spot: number }> }>)) {
        for (const a of v.assigned_spots || []) all.push(a.spot)
      }
      return all
    })
    expect(spots.length).toBe(11)
    for (const s of spots) {
      expect(FIXED_EXCLUDED).not.toContain(s)
      expect([400, 401]).not.toContain(s)
    }
  })

  test('車位不足防護：需求戶數超過可用車位 → 彩排報告顯示失敗（不崩潰）', async ({ page }) => {
    await gotoAdminAsAuthed(page)
    await page.click('.tab-btn[data-tab="settings"]')
    // 排除 48 個車位 → 可用 = 486 - 14(固定) - 48 = 424
    const excluded = Array.from({ length: 48 }, (_, i) => 200 + i).join(',')
    await page.fill('#excludedSpotsInput', excluded)
    await page.click('#manageExcludedSpotsBtn')
    // count 上限 472 → 模擬 472 戶 → idx%10===9 共 47 戶失敗 → 425 戶驗證成功 > 424 可用
    await page.fill('#testUserCount', '472')
    await page.click('#runTestLotteryBtn')

    // runLottery 車位不足錯誤 → runTestLottery 捕捉並寫入失敗報告
    await expect(page.locator('#testResultArea')).toContainText('抽籤彩排失敗')
    await expect(page.locator('.toast-container')).toContainText('超過可用車位數')
  })
})
