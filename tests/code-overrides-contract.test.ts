// 蓋寫層（parking_code_overrides）跨頁契約測試
//
// 契約定義：
//   寫入端（admin/assets/admin-logic.js setCodeOverrides）：
//     localStorage['parking_code_overrides'] = JSON.stringify({ [unit_no]: "6位數字新碼" })
//   讀取端（index.html 驗證流程）：
//     JSON.parse(localStorage.getItem('parking_code_overrides') || '{}')  → 壞 JSON 回退 {}
//     生效碼 = overrides[unit_no] || PARKING_DATA[unit_no].code
//
// 本檔鎖住三件事：
//   1) 資料語義：蓋寫優先、無蓋寫回退原碼、壞 JSON 防禦、空值回退
//   2) 整批重發語義：新碼 6 位數字、全庫唯一、與原碼不同
//   3) 靜態鍵名鎖：index.html（讀）與 admin-logic.js（寫）原始碼都引用同一鍵名
//      ——跨頁接線的行為驗證在 tests/e2e/admin-flow.spec.ts（真瀏覽器兩頁同源）

import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PARKING_DATA } from '../parking-logic'

const OVERRIDES_KEY = 'parking_code_overrides'

// ── 讀取端 helper：與 index.html 驗證流程同一解析式 ──────────────
function loadOverrides(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(OVERRIDES_KEY) || '{}')
  } catch {
    return {}
  }
}

function effectiveCode(unit_no: string): string {
  const overrides = loadOverrides()
  return overrides[unit_no] || (PARKING_DATA[unit_no] ? PARKING_DATA[unit_no].code : '')
}

// ── 寫入端 helper：與 admin-logic.js setCodeOverrides 同一序列化式 ──
function saveOverrides(map: Record<string, string>): void {
  localStorage.setItem(OVERRIDES_KEY, JSON.stringify(map))
}

const SAMPLE_UNIT = 'A1-01F-01'

describe('蓋寫層資料契約：優先序與防禦', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('有蓋寫時生效碼＝蓋寫值（admin 寫 → 住戶端讀到新碼）', () => {
    const original = PARKING_DATA[SAMPLE_UNIT].code
    expect(original).toMatch(/^\d{6}$/)
    saveOverrides({ [SAMPLE_UNIT]: '999999' })
    expect(effectiveCode(SAMPLE_UNIT)).toBe('999999')
    expect(effectiveCode(SAMPLE_UNIT)).not.toBe(original)
  })

  it('無蓋寫時生效碼回退 PARKING_DATA 原碼', () => {
    saveOverrides({ 'X9-99F-99': '111111' }) // 蓋寫別戶
    expect(effectiveCode(SAMPLE_UNIT)).toBe(PARKING_DATA[SAMPLE_UNIT].code)
  })

  it('overrides 為空物件時回退原碼', () => {
    saveOverrides({})
    expect(effectiveCode(SAMPLE_UNIT)).toBe(PARKING_DATA[SAMPLE_UNIT].code)
  })

  it('鍵不存在於 localStorage（null）時回退原碼', () => {
    expect(effectiveCode(SAMPLE_UNIT)).toBe(PARKING_DATA[SAMPLE_UNIT].code)
  })

  it('壞 JSON 不炸：讀取端回退 {}、生效碼回退原碼（兩端皆有 try/catch）', () => {
    localStorage.setItem(OVERRIDES_KEY, '{not-valid-json')
    expect(loadOverrides()).toEqual({})
    expect(effectiveCode(SAMPLE_UNIT)).toBe(PARKING_DATA[SAMPLE_UNIT].code)
  })

  it('契約鍵名為完整戶號（unit_no 原樣），非姓名或碼', () => {
    saveOverrides({ [SAMPLE_UNIT]: '222222' })
    const overrides = loadOverrides()
    expect(Object.keys(overrides)).toContain(SAMPLE_UNIT)
    expect(PARKING_DATA[SAMPLE_UNIT]).toBeDefined()
  })
})

describe('整批重發語義（regenCodesBtn → 蓋寫層）', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('對全庫重發：每筆 6 位數字、與原碼不同、全庫唯一、unit_no 原樣', () => {
    const units = Object.keys(PARKING_DATA)
    expect(units.length).toBeGreaterThan(500)

    // 模擬 regenerateAllCodes 的核心語義：usedSet 含全庫原碼，新碼避撞
    const usedCodes = new Set(units.map(u => PARKING_DATA[u].code))
    const regenerated: Record<string, string> = {}
    for (const unit of units) {
      let newCode: string
      do {
        newCode = Math.floor(100000 + Math.random() * 900000).toString()
      } while (usedCodes.has(newCode))
      usedCodes.add(newCode)
      regenerated[unit] = newCode
    }
    saveOverrides(regenerated)

    const overrides = loadOverrides()
    expect(Object.keys(overrides).sort()).toEqual(units.sort())
    for (const unit of units) {
      expect(overrides[unit]).toMatch(/^\d{6}$/)          // 6 位數字
      expect(overrides[unit]).not.toBe(PARKING_DATA[unit].code) // 與原碼不同
      expect(effectiveCode(unit)).toBe(overrides[unit])   // 生效碼切換到新碼
    }
    expect(new Set(Object.values(overrides)).size).toBe(units.length) // 全庫唯一
  })
})

describe('靜態鍵名鎖：共用核心 ParkingCore 持有驗證邏輯', () => {
  const repoRoot = resolve(__dirname, '..')
  const indexHtml = readFileSync(resolve(repoRoot, 'index.html'), 'utf-8')
  const adminLogic = readFileSync(resolve(repoRoot, 'admin/assets/admin-logic.js'), 'utf-8')
  const adminHtml = readFileSync(resolve(repoRoot, 'admin/admin.html'), 'utf-8')
  const parkingCore = readFileSync(resolve(repoRoot, 'assets/parking-core.js'), 'utf-8')

  it('parking-core.js（共用核心，唯一讀取端）引用 parking_code_overrides', () => {
    expect(parkingCore).toContain(OVERRIDES_KEY)
  })

  it('admin-logic.js（寫入端）引用 parking_code_overrides', () => {
    expect(adminLogic).toContain(OVERRIDES_KEY)
  })

  it('住戶端 index.html 與抽籤彩排 admin-logic.js 都走共用核心（不得各自內聯驗證式）', () => {
    // index.html 載入共用核心並委派（step1 驗證、step2 綁定）
    expect(indexHtml).toContain('<script src="assets/parking-core.js"></script>')
    expect(indexHtml).toContain('window.ParkingCore.verifyCode(')
    expect(indexHtml).toContain('window.ParkingCore.bindPlate(')
    // 抽籤彩排走同一核心（走正式驗證邏輯，不得自帶簡化副本）
    expect(adminLogic).toContain('window.ParkingCore.verifyCode(')
    expect(adminLogic).toContain('window.ParkingCore.bindPlate(')
    expect(adminLogic).toContain('window.ParkingCore.getEffectiveCode(')
    // admin.html 載入順序：核心在前（模組 admin-logic.js 依賴 window.ParkingCore）
    expect(adminHtml).toContain('parking-core.js')
    expect(adminHtml.indexOf('parking-core.js')).toBeLessThan(adminHtml.indexOf('parking-data.js'))
  })

  it('共用核心含「|| {}」預設與 JSON.parse（壞 JSON 防禦在核心）；admin 寫入端同式保留', () => {
    // parking-core.js 內聯讀取式（getEffectiveCode 內）
    expect(parkingCore).toContain("JSON.parse(localStorage.getItem(PARKING_CORE_OVERRIDES_KEY) || '{}')")
    // admin-logic.js 走常數包裝：getCodeOverrides() 內同式（STORAGE_KEY_CODE_OVERRIDES = 同一鍵名）
    expect(adminLogic).toContain("STORAGE_KEY_CODE_OVERRIDES = '" + OVERRIDES_KEY + "'")
    expect(adminLogic).toContain("JSON.parse(localStorage.getItem(STORAGE_KEY_CODE_OVERRIDES) || '{}')")
  })

  it('簡化模擬副本已移除：runTestLottery 不得自帶抽籤碼生成（走正式 verifyCode→runLottery）', () => {
    expect(adminLogic).not.toContain('function generateTestUsers')
    expect(adminLogic).toContain("runLottery({ mode: 'test' })")
  })
})
