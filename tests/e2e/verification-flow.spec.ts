// tests/e2e/verification-flow.spec.ts
import { test, expect } from '@playwright/test'

const BASE_URL = 'https://rickchangtw.github.io/parking-verify/'

test.describe('機車位驗證系統 E2E 測試', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(BASE_URL)
    await page.evaluate(() => localStorage.clear())
  })

  test('完整流程：輸入完整戶號 → 驗證 → 綁定車牌 → 顯示結果', async ({ page }) => {
    await page.fill('#unit_no', 'A1-05F-01')
    await page.fill('#code', '002692')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#step2')).toBeVisible()
    await expect(page.locator('#step2')).toContainText('請輸入車牌號碼')

    await page.fill('#plate', 'ABC-1234')
    await page.click('#step2 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('.result-value').first()).toContainText('A1-05F-01')
    await expect(page.locator('.result-value').nth(2)).toContainText('ABC-1234')
  })

  test('簡寫格式：輸入 A1-05F → 顯示選項提示', async ({ page }) => {
    await page.fill('#unit_no', 'A1-05F')
    await page.fill('#code', '002692')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#alert1')).toBeVisible()
    await expect(page.locator('#alert1')).toContainText('該樓層有 4 戶')
    await expect(page.locator('#alert1')).toContainText('A1-05F-01')
    await expect(page.locator('#alert1')).toContainText('A1-05F-02')
    await expect(page.locator('#alert1')).toContainText('A1-05F-03')
    await expect(page.locator('#alert1')).toContainText('A1-05F-04')
  })

  test('錯誤驗證碼顯示錯誤', async ({ page }) => {
    await page.fill('#unit_no', 'A1-05F-01')
    await page.fill('#code', '000000')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#alert1')).toBeVisible()
    await expect(page.locator('#alert1')).toContainText('驗證碼錯誤')
  })

  test('不存在戶號顯示錯誤', async ({ page }) => {
    await page.fill('#unit_no', 'Z9-99Z-01')
    await page.fill('#code', '000000')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#alert1')).toBeVisible()
    await expect(page.locator('#alert1')).toContainText('查無此戶號')
  })

  test('已綁定車牌直接顯示結果（不需重複綁定）', async ({ page }) => {
    await page.evaluate(() => {
      localStorage.setItem('parking_bindings', JSON.stringify({
        'A1-05F-01': {
          name: '測試住戶',
          code: '002692',
          plate: 'XYZ-5678',
          bound_at: '2026-12-22T10:00:00.000Z'
        }
      }))
    })

    await page.fill('#unit_no', 'A1-05F-01')
    await page.fill('#code', '002692')
    await page.click('#step1 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('.result-value').nth(2)).toContainText('XYZ-5678')
  })

  test('重置功能：重新查詢後可重新綁定（換不同戶號）', async ({ page }) => {
    // 先綁定 A1-05F-01
    await page.evaluate(() => {
      localStorage.setItem('parking_bindings', JSON.stringify({
        'A1-05F-01': {
          name: '測試住戶',
          code: '002692',
          plate: 'OLD-1111',
          bound_at: '2026-12-22T10:00:00.000Z'
        }
      }))
    })

    // 驗證 A1-05F-01 進入結果頁
    await page.fill('#unit_no', 'A1-05F-01')
    await page.fill('#code', '002692')
    await page.click('#step1 .btn-primary')
    await expect(page.locator('#step3')).toBeVisible()

    // 點擊重新查詢
    await page.click('#step3 .btn-primary')

    // 回到步驟 1
    await expect(page.locator('#step1')).toBeVisible()

    // 使用不同戶號 A1-05F-02 進行新綁定 (同樓層不同戶，驗證碼不同)
    await page.fill('#unit_no', 'A1-05F-02')
    await page.fill('#code', '217252')  // A1-05F-02 的驗證碼
    await page.click('#step1 .btn-primary')
    
    await expect(page.locator('#step2')).toBeVisible()
    await page.fill('#plate', 'NEW-2222')
    await page.click('#step2 .btn-primary')

    await expect(page.locator('#step3')).toBeVisible()
    await expect(page.locator('.result-value').first()).toContainText('A1-05F-02')
    await expect(page.locator('.result-value').nth(2)).toContainText('NEW-2222')
  })

  test('120 戶資料完整載入', async ({ page }) => {
    await expect(page.locator('text=總住戶數')).toBeVisible()
    await expect(page.locator('text=120')).toBeVisible()
  })

  test('響應式設計：手機版面正常', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 })
    await expect(page.locator('h1')).toBeVisible()
    await expect(page.locator('#unit_no')).toBeVisible()
    await expect(page.locator('#code')).toBeVisible()
  })
})
