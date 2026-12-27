// 管理員後台（admin/）E2E 測試——補 admin 零自動化測試缺口
//
// 陷阱（務必遵守，詳見 tests/README.md）：
//   1) file:// 下 type="module" 被 CORS 擋 → 一律走 http（webServer 自動起 python3 -m http.server 3000）
//   2) admin 未登入會 redirect；斷言路徑 /\/admin\/?$/（http.server 直接回 /admin/index.html，同樣匹配）
//   3) runLottery / regenerateAllCodes 走原生 window.confirm → 用 page.on('dialog') 自動接受
//   4) 按鈕所在分頁：startLotteryBtn/regenCodesBtn 在「儀表板」、exportHouseholdsBtn 在「戶籍管理」、
//      excludedSpotsInput/manageExcludedSpotsBtn/runTestLotteryBtn 在「設定」；
//      #lotteryModal 開啟時攔截分頁點擊，先關閉再切分頁
//   5) runTestLottery（抽籤彩排）不經 confirm，報告顯示在 #testResultArea 而非 #lotteryModal；
//      存在正式綁定時會 toast 防護拒絕執行（詳 tests/e2e/test-lottery-rehearsal.spec.ts）
//   6) 本機 WebKit 滑鼠座標錯亂（環境 bug）→ beforeEach 統一 skip，chromium+firefox 為主要覆蓋

import { test, expect, Page } from '@playwright/test'

test.beforeEach(({ browserName }) => {
  // WebKit 跳過：macOS 26 beta 上 Playwright WebKit driver 的滑鼠事件座標錯亂
  // （目標 (640,477) 實際落在 (-479,1608)，任何 click 都落空；鍵盤事件正常）。
  // chromium + firefox 完整覆蓋同一流程；待上游修復後移除此 skip。
  test.skip(browserName === 'webkit', 'WebKit mouse coords broken on macOS 26 (upstream bug)')
})

const ADMIN_PAGE = '/admin/admin.html'
const ADMIN_LOGIN = '/admin/index.html'
const USER_PAGE = '/index.html'
const SAMPLE_UNIT = 'A1-01F-01'
const TOTAL_UNITS = 598
const FIXED_EXCLUDED = [335, 336, 337, 338, 339, 340, 341, 342, 33, 34, 35, 36, 37, 109]

// 登入態注入：admin-logic.js checkAuth() 讀 sessionStorage
async function gotoAdminAsAuthed(page: Page): Promise<void> {
  // 核決 #3（2026-12-27）：admin 抽籤會打 /registrations／/lottery/assign——
  // E2E 必須斷開 API，避免汙染線上 DB（use addInitScript 設 USE_API=false 會被 api-proxy.js 覆寫，故用 route abort）。
  await page.route(/parking-api/, (route) => route.abort())
  await page.addInitScript(() => {
    sessionStorage.setItem('admin_auth', 'true')
    sessionStorage.setItem('admin_login_time', Date.now().toString())
  })
  await page.goto(ADMIN_PAGE)
}

// seed 綁定資料：admin-logic.js 的 runLottery 資格為 bound_at（新流程：驗證登記即可抽籤；
// 車牌待中籤後由住戶端綁定介面另行綁定；舊版已綁定資料相容）
async function seedBindings(page: Page, bindings: Record<string, Record<string, unknown>>): Promise<void> {
  await page.addInitScript((data) => {
    localStorage.setItem('parking_bindings', JSON.stringify(data))
  }, bindings)
}

// 住戶端 step1 驗證（跨頁契約用）
async function tryVerifyOnUserPage(page: Page, unit: string, code: string): Promise<string> {
  await page.goto(USER_PAGE)
  await page.fill('#unit_no', unit)
  await page.fill('#code', code)
  await page.locator('#step1 button.btn-primary').click()
  // P4.2：USE_API=true 時驗證含 apiFetch 網路等待，alert／step3 皆非同步出現——等任一落定再讀
  await page.waitForFunction(() => {
    const a = document.querySelector('#alert1')
    const s3 = document.querySelector('#step3')
    return Boolean((a && a.textContent && a.textContent.trim()) || (s3 && s3.classList.contains('active')))
  }, null, { timeout: 10000 })
  return page.evaluate(() => document.querySelector('#alert1')?.textContent?.trim() || '')
}

test.describe('admin 認證', () => {
  test('未登入開 admin.html 應 redirect 到登入頁', async ({ page }) => {
    await page.goto(ADMIN_PAGE) // 不注入 auth
    await page.waitForURL(/\/index\.html$/)
    await expect(page.locator('#password')).toBeVisible()
  })

  test('登入頁：錯誤密碼（點擊送出）顯示錯誤訊息', async ({ page }) => {
    await page.goto(ADMIN_LOGIN)
    await page.fill('#password', 'wrong-password')
    await page.click('#submitBtn')
    await expect(page.locator('#errorMsg')).toContainText('密碼錯誤')
  })

  // Enter 鍵單次提交：keydown handler 已 preventDefault 阻止原生隱式提交，
  // 不會再觸發第二次 handler（曾為 TDD-RED：二次空提交覆蓋「密碼錯誤」為「請輸入密碼」）
  test('登入頁：Enter 送出錯誤密碼應顯示「密碼錯誤」（不被二次空提交覆蓋）', async ({ page }) => {
    await page.goto(ADMIN_LOGIN)
    await page.fill('#password', 'wrong-password')
    await page.locator('#password').press('Enter')
    await expect(page.locator('#errorMsg')).toContainText('密碼錯誤')
  })

  test('登入頁：正確密碼進入 admin.html 儀表板', async ({ page }) => {
    await page.goto(ADMIN_LOGIN)
    await page.fill('#password', 'admin123')
    await page.click('#submitBtn')
    await page.waitForURL(/\/admin\/admin\.html$/)
    await expect(page.locator('#statTotal')).toHaveText(TOTAL_UNITS.toLocaleString())
  })

  test('登出後清 sessionStorage 並回登入頁', async ({ page }) => {
    // 不用 addInitScript（它會在每次導航重新注入 auth，污染登出後斷言）——
    // 改為載入後以 evaluate 注入再 reload
    await page.goto(ADMIN_PAGE) // 未登入 → redirect 登入頁
    await page.evaluate(() => {
      sessionStorage.setItem('admin_auth', 'true')
      sessionStorage.setItem('admin_login_time', Date.now().toString())
    })
    await page.goto(ADMIN_PAGE)
    await page.click('#logoutBtn')
    await page.waitForURL(/\/index\.html$/)
    const auth = await page.evaluate(() => sessionStorage.getItem('admin_auth'))
    expect(auth).toBeNull()
  })
})

test.describe('admin 戶籍管理', () => {
  test('戶籍表列載入 598 戶', async ({ page }) => {
    await gotoAdminAsAuthed(page)
    await page.click('.tab-btn[data-tab="households"]')
    await expect(page.locator('#resultsCount')).toContainText('598')
    await expect(page.locator(`#householdsTbody tr[data-unit="${SAMPLE_UNIT}"]`)).toBeVisible()
  })

  test('碼檢視 modal：masked → 顯示 6 位生效碼', async ({ page }) => {
    const now = new Date().toISOString()
    await seedBindings(page, {
      [SAMPLE_UNIT]: { code: '111111', verified_at: now, plate: null, bound_at: null },
    })
    await gotoAdminAsAuthed(page)
    await page.click('.tab-btn[data-tab="households"]')

    const viewBtn = page.locator(`#householdsTbody tr[data-unit="${SAMPLE_UNIT}"] button[data-action="viewCode"]`)
    await expect(viewBtn).toBeVisible()
    await viewBtn.click()

    await expect(page.locator('#codeModal')).toBeVisible()
    await expect(page.locator('#codeModalUnit')).toContainText(SAMPLE_UNIT)
    await expect(page.locator('#codeModalValue')).toHaveText('******')

    await page.click('#toggleCodeBtn')
    await expect(page.locator('#codeModalValue')).toHaveText(/^.{6}$/)
    await page.click('#codeModalClose')
    await expect(page.locator('#codeModal')).not.toBeVisible()
  })

  test('CSV 匯出觸發下載（.csv 檔名）', async ({ page }) => {
    await gotoAdminAsAuthed(page)
    await page.click('.tab-btn[data-tab="households"]') // exportHouseholdsBtn 在戶籍管理分頁
    const downloadPromise = page.waitForEvent('download')
    await page.click('#exportHouseholdsBtn')
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/\.csv$/)
  })
})

test.describe('admin 抽籤（含多回合排除）', () => {
  test('單回合：分配唯一車位、避開固定排除清單、審計含排除統計', async ({ page }) => {
    const now = new Date().toISOString()
    await seedBindings(page, {
      [SAMPLE_UNIT]: { code: '111111', verified_at: now, plate: 'ABC-0001', bound_at: now },
      'A2-01F-01': { code: '222222', verified_at: now, plate: 'ABC-0002', bound_at: now },
    })
    await gotoAdminAsAuthed(page)
    // startLotteryBtn 在「儀表板」分頁
    page.on('dialog', d => d.accept())
    await page.click('#startLotteryBtn')

    // 結果 modal：2 戶分配
    await expect(page.locator('#lotteryModal')).toBeVisible()
    await expect(page.locator('#lotteryResultsBody tr')).toHaveCount(2)

    // storage：assigned_spots 各 1 筆、車位唯一、不在固定排除清單
    const assignments = await page.evaluate((unit) => {
      const storage = JSON.parse(localStorage.getItem('parking_bindings') as string)
      return [unit, 'A2-01F-01'].map(u => storage[u].assigned_spots[0].spot as number)
    }, SAMPLE_UNIT)
    expect(new Set(assignments).size).toBe(2)
    for (const spot of assignments) {
      expect(spot).toBeGreaterThanOrEqual(1)
      expect(spot).toBeLessThanOrEqual(486)
      expect(FIXED_EXCLUDED).not.toContain(spot)
    }

    // 審計：lottery_run 含排除統計（14 固定排除、0 歷回合、可用 472）
    const auditMeta = await page.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('parking_audit_log') as string)
      const entry = log.find(e => e.type === 'lottery_run' && e.operator === 'admin')
      return entry.metadata
    })
    expect(auditMeta.count).toBe(2)
    expect(auditMeta.previously_assigned_count).toBe(0)
    expect(auditMeta.available_after_exclusion).toBe(486 - FIXED_EXCLUDED.length)
    await page.click('#lotteryModalClose')
  })

  test('新流程抽籤資格：已驗證登記（未綁車牌）即可抽籤，車牌欄顯示尚未綁定', async ({ page }) => {
    const now = new Date().toISOString()
    // seed：兩戶僅完成驗證登記（bound_at；plate 留 null）——新流程中籤前車牌尚未綁定
    await seedBindings(page, {
      [SAMPLE_UNIT]: { code: '111111', verified_at: now, plate: null, bound_at: now },
      'A2-01F-01': { code: '222222', verified_at: now, plate: null, bound_at: now },
    })
    await gotoAdminAsAuthed(page)
    page.on('dialog', d => d.accept())
    await page.click('#startLotteryBtn')

    // 結果 modal：2 戶分配；車牌欄顯示「尚未綁定」
    await expect(page.locator('#lotteryModal')).toBeVisible()
    await expect(page.locator('#lotteryResultsBody tr')).toHaveCount(2)
    await expect(page.locator('#lotteryResultsBody')).toContainText('尚未綁定')

    // modal 免責聲明（單一共用常數）可見
    await expect(page.locator('#lotteryModal .lottery-disclaimer')).toContainText('管理委員會正式公告為準')

    // 抽籤資格審計：count=2（登記即抽籤資格）
    const auditMeta = await page.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('parking_audit_log') as string)
      return log.find(e => e.type === 'lottery_run' && e.operator === 'admin').metadata
    })
    expect(auditMeta.count).toBe(2)

    // MD 預覽含免責聲明（publishLotteryToDiscourse 與 modal 同一常數）
    // （MD 產出函式已在彩排規格驗證；此處驗證 modal 內嵌聲明即可）
    await page.click('#lotteryModalClose')
  })

  test('多回合排除：歷回合已分配車位不再被分配', async ({ page }) => {
    const now = new Date().toISOString()
    const HISTORY = [50, 51, 52]
    await seedBindings(page, {
      [SAMPLE_UNIT]: {
        code: '111111', verified_at: now, plate: 'ABC-0001', bound_at: now,
        assigned_spots: [{ spot: HISTORY[0], lottery_time: now, mode: 'official' }],
        assigned_spot: '050',
      },
      'A2-01F-01': {
        code: '222222', verified_at: now, plate: 'ABC-0002', bound_at: now,
        assigned_spots: [{ spot: HISTORY[1], lottery_time: now, mode: 'official' }],
        assigned_spot: '051',
      },
      'A3-01F-01': {
        code: '333333', verified_at: now, plate: 'ABC-0003', bound_at: now,
        assigned_spots: [{ spot: HISTORY[2], lottery_time: now, mode: 'official' }],
        assigned_spot: '052',
      },
    })
    await gotoAdminAsAuthed(page)
    page.on('dialog', d => d.accept())
    await page.click('#startLotteryBtn')
    await expect(page.locator('#lotteryModal')).toBeVisible()

    // storage：3 戶 assigned_spots 累積為 2 筆；新車位不與歷回合交集
    const allDrawn = await page.evaluate(() => {
      const storage = JSON.parse(localStorage.getItem('parking_bindings') as string)
      return Object.values(storage).map((b: Record<string, { assigned_spots: { spot: number }[] }>) =>
        b.assigned_spots.map(a => a.spot),
      )
    })
    for (const spots of allDrawn) {
      expect(spots).toHaveLength(2)
      expect(new Set(spots).size).toBe(2)
    }
    const newSpots = allDrawn.map((s: number[]) => s[1])
    for (const spot of newSpots) {
      expect(HISTORY).not.toContain(spot)          // 歷回合排除
      expect(FIXED_EXCLUDED).not.toContain(spot)   // 固定排除
    }

    // 審計：previously_assigned_count = 3、available = 486 - 14 - 3 = 469
    const auditMeta = await page.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('parking_audit_log') as string)
      return log.find(e => e.type === 'lottery_run' && e.operator === 'admin').metadata
    })
    expect(auditMeta.previously_assigned_count).toBe(3)
    expect(auditMeta.available_after_exclusion).toBe(486 - FIXED_EXCLUDED.length - 3)
    await page.click('#lotteryModalClose')
  })
})

test.describe('整批重發 → 蓋寫層 → 跨頁住戶端（同一 context 共享 localStorage）', () => {
  test('整批重發：全庫新碼、審計記錄、住戶端舊碼失效新碼生效', async ({ page, context }) => {
    await gotoAdminAsAuthed(page)

    // 取原碼（regen 前先讀 PARKING_DATA）
    const originalCode = await page.evaluate((unit) => window.PARKING_DATA[unit].code, SAMPLE_UNIT)

    // regenCodesBtn 在「儀表板」分頁
    page.on('dialog', d => d.accept())
    await page.click('#regenCodesBtn')

    // 蓋寫層：全庫 598 筆、6 位數字、與原碼不同、全庫唯一
    await expect.poll(() =>
      page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('parking_code_overrides') || '{}')).length),
    ).toBe(TOTAL_UNITS)

    const overrides = await page.evaluate(() => JSON.parse(localStorage.getItem('parking_code_overrides') as string))
    expect(new Set(Object.values(overrides)).size).toBe(TOTAL_UNITS)
    expect(overrides[SAMPLE_UNIT]).toMatch(/^\d{6}$/)
    expect(overrides[SAMPLE_UNIT]).not.toBe(originalCode)

    // 審計：code_regenerated batch count = 598
    const auditEntry = await page.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('parking_audit_log') as string)
      return log.find(e => e.type === 'code_regenerated')
    })
    expect(auditEntry.metadata.batch).toBe(true)
    expect(auditEntry.metadata.count).toBe(TOTAL_UNITS)

    // 跨頁：同 context 新頁開住戶端
    const userPage = await context.newPage()

    // 舊碼失效
    const failMsg = await tryVerifyOnUserPage(userPage, SAMPLE_UNIT, originalCode)
    expect(failMsg).toContain('錯誤')

    // 新碼（蓋寫層）生效 → 新流程：驗證即登記完成（step3 結果卡；車牌留待中籤後另介面綁定）
    const okMsg = await tryVerifyOnUserPage(userPage, SAMPLE_UNIT, overrides[SAMPLE_UNIT])
    expect(okMsg).not.toContain('錯誤')
    await expect(userPage.locator('#step3')).toHaveClass(/active/)
    await userPage.close()
  })
})

test.describe('稽核日誌', () => {
  test('審計分頁顯示 admin_login 等事件', async ({ page }) => {
    await gotoAdminAsAuthed(page) // init 即記錄 admin_login
    await page.click('.tab-btn[data-tab="audit"]')
    await expect(page.locator('#auditTbody tr').first()).toBeVisible()
    await expect(page.locator('#auditTbody')).toContainText('管理員登入')
  })
})

test.describe('手動排除車位（設定分頁）', () => {
  test('輸入排除車位並儲存 → parking_lottery_excluded 寫入、審計記錄、抽籤排除生效', async ({ page }) => {
    await gotoAdminAsAuthed(page)
    await page.click('.tab-btn[data-tab="settings"]')

    await page.fill('#excludedSpotsInput', '400, 401')
    await page.click('#manageExcludedSpotsBtn')

    // storage：僅使用者額外排除（固定 14 筆另行生效，不寫入此 key）
    const stored = await page.evaluate(() => localStorage.getItem('parking_lottery_excluded'))
    expect(stored).toBe('400,401')

    // 審計：lottery_excluded 記錄新增明細
    const excludedAudit = await page.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('parking_audit_log') as string)
      return log.find(e => e.type === 'lottery_excluded')?.metadata
    })
    expect(excludedAudit.added).toEqual([400, 401])
    expect(excludedAudit.total).toBe(2)

    // 抽籤排除生效：seed 1 戶、可用 = 486 - 14 - 2 = 470
    await page.evaluate((unit) => {
      const now = new Date().toISOString()
      localStorage.setItem('parking_bindings', JSON.stringify({
        [unit]: { code: '111111', verified_at: now, plate: 'ABC-0001', bound_at: now },
      }))
    }, SAMPLE_UNIT)
    // startLotteryBtn 在「儀表板」分頁，先切回去；抽籤有確認對話框，先註冊自動接受
    await page.click('.tab-btn[data-tab="dashboard"]')
    page.on('dialog', d => d.accept())
    await page.click('#startLotteryBtn')
    await expect(page.locator('#lotteryModal')).toBeVisible()
    const auditMeta = await page.evaluate(() => {
      const log = JSON.parse(localStorage.getItem('parking_audit_log') as string)
      return log.find(e => e.type === 'lottery_run' && e.operator === 'admin').metadata
    })
    expect(auditMeta.available_after_exclusion).toBe(486 - FIXED_EXCLUDED.length - 2)

    // 關閉抽籤結果 modal（否則遮罩攔截後續分頁點擊）
    await page.click('#lotteryModalClose')
    await expect(page.locator('#lotteryModal')).toBeHidden()

    // 抽籤彩排防護：存在正式綁定（非 test_mode）時必須拒絕執行，避免彩排污染正式資料
    // （彩排的「正式流程 + 同份排除清單」驗證移至 tests/e2e/test-lottery-rehearsal.spec.ts，於乾淨環境執行）
    await page.click('.tab-btn[data-tab="settings"]')
    await page.fill('#testUserCount', '50')
    await page.click('#runTestLotteryBtn')
    await expect(page.locator('.toast-container')).toContainText('正式綁定')
    const testModeCount = await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('parking_bindings') || '{}')
      return Object.values(s as Record<string, { test_mode?: boolean }>).filter(e => e.test_mode).length
    })
    expect(testModeCount).toBe(0)
  })
})
