// tests/parking-logic.test.ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  PARKING_DATA,
  normalizeUnitNo,
  findMatchingUnit,
  verifyCode,
  bindPlate,
  resetBinding,
  getBindingStatus,
  exportBindingsCSV,
  getStats,
  getStorage,
  setStorage,
} from '../parking-logic.ts'

// Mock localStorage
const mockStorage: Record<string, string> = {}
vi.stubGlobal('localStorage', {
  getItem: (key: string) => mockStorage[key] || null,
  setItem: (key: string, value: string) => { mockStorage[key] = value },
  removeItem: (key: string) => { delete mockStorage[key] },
  clear: () => { Object.keys(mockStorage).forEach(k => delete mockStorage[k]) },
})

describe('parking-logic 核心函數', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  describe('normalizeUnitNo', () => {
    it('去除空白並轉大寫', () => {
      expect(normalizeUnitNo('  a1-05f-01  ')).toBe('A1-05F-01')
    })
  })

  describe('findMatchingUnit', () => {
    it('完整戶號直接匹配', () => {
      const matches = findMatchingUnit('A1-05F-01', PARKING_DATA)
      expect(matches).toEqual(['A1-05F-01'])
    })

    it('簡寫格式返回該樓層所有戶號', () => {
      const matches = findMatchingUnit('A1-05F', PARKING_DATA)
      // 新資料：每棟每樓層僅 1 戶
      expect(matches.length).toBe(1)
      expect(matches.every(m => m.startsWith('A1-05F-'))).toBe(true)
    })

    it('不存在的戶號返回空陣列', () => {
      const matches = findMatchingUnit('Z9-99Z', PARKING_DATA)
      expect(matches).toEqual([])
    })
  })

  describe('verifyCode', () => {
    it('正確驗證碼返回 ok', () => {
      const result = verifyCode('A1-05F-01', '288389', PARKING_DATA)
      expect(result.ok).toBe(true)
    })

    it('錯誤驗證碼返回錯誤', () => {
      const result = verifyCode('A1-05F-01', '000000', PARKING_DATA)
      expect(result.ok).toBe(false)
      expect(result.error).toBe('驗證碼錯誤')
    })

    it('不存在戶號返回錯誤', () => {
      const result = verifyCode('Z9-99Z-01', '002692', PARKING_DATA)
      expect(result.ok).toBe(false)
      expect(result.error).toBe('查無此戶號')
    })
  })

  describe('bindPlate', () => {
    it('成功綁定車牌', () => {
      const result = bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      expect(result.ok).toBe(true)
      expect(result.entry?.plate).toBe('ABC-1234')
      expect(result.entry?.name).toBe(PARKING_DATA['A1-05F-01'].name)
    })

    it('車牌自動轉大寫', () => {
      const result = bindPlate('A1-05F-01', 'abc-1234', PARKING_DATA)
      expect(result.entry?.plate).toBe('ABC-1234')
    })

    it('不存在戶號無法綁定', () => {
      const result = bindPlate('Z9-99Z-01', 'ABC-1234', PARKING_DATA)
      expect(result.ok).toBe(false)
    })
  })

  describe('resetBinding', () => {
    it('重置後查無綁定', () => {
      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      resetBinding('A1-05F-01')
      expect(getBindingStatus('A1-05F-01')).toBeNull()
    })
  })

  describe('exportBindingsCSV', () => {
    it('包含標題列', () => {
      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      const csv = exportBindingsCSV()
      expect(csv).toContain('unit_no,name,code,plate,bound_at')
    })

    it('包含綁定資料', () => {
      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      const csv = exportBindingsCSV()
      expect(csv).toContain('A1-05F-01')
      expect(csv).toContain('ABC-1234')
    })
  })

  describe('getStats', () => {
    it('正確統計總數與綁定數', () => {
      const stats = getStats(PARKING_DATA)
      expect(stats.total).toBe(380)
      expect(stats.bound).toBe(0)
      expect(stats.pending).toBe(380)

      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      const stats2 = getStats(PARKING_DATA)
      expect(stats2.bound).toBe(1)
      expect(stats2.pending).toBe(379)
    })
  })
})
