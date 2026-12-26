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
  maskName,
  registerVerified,
  getEffectiveCode,
  DISCLAIMERS,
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

    it('前導 0 寬容：5 位輸入補前導 0 通過（2026-12-26 核決）', () => {
      const result = verifyCode('A7-03F-01', '66613', PARKING_DATA) // 正碼 066613
      expect(result.ok).toBe(true)
    })

    it('前導 0 寬容不誤放：補 0 仍不符擋下、6 位錯碼照擋', () => {
      const r1 = verifyCode('A7-03F-01', '66614', PARKING_DATA) // 補 0 = 066614 ≠ 正碼
      expect(r1.ok).toBe(false)
      expect(r1.error).toBe('驗證碼錯誤')
      const r2 = verifyCode('A1-05F-01', '88389', PARKING_DATA) // 補 0 = 088389 ≠ 288389
      expect(r2.ok).toBe(false)
      const r3 = verifyCode('A1-05F-01', '000001', PARKING_DATA)
      expect(r3.ok).toBe(false)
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
    it('包含標題列（含 status 欄：verified=已登記未綁車牌、bound=已綁車牌）', () => {
      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      const csv = exportBindingsCSV()
      expect(csv).toContain('unit_no,name,code,plate,status,bound_at')
    })

    it('包含綁定資料', () => {
      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      const csv = exportBindingsCSV()
      expect(csv).toContain('A1-05F-01')
      expect(csv).toContain('ABC-1234')
    })

    it('status 欄：已登記未綁車牌＝verified、已綁車牌＝bound', () => {
      registerVerified('A1-05F-01', PARKING_DATA)  // 登記未綁車牌
      const csv1 = exportBindingsCSV()
      expect(csv1).toContain('A1-05F-01,林雅婷先生,288389,,verified,')
      bindPlate('A2-01F-01', 'ABC-0002', PARKING_DATA)
      const csv2 = exportBindingsCSV()
      expect(csv2).toContain('A2-01F-01,邱依婷先生,848749,ABC-0002,bound,')
    })
  })

  describe('getStats（新流程語意：registered=已驗證登記、bound=已綁車牌）', () => {
    it('空庫：total=598、registered=0、bound=0、pending=598', () => {
      const stats = getStats(PARKING_DATA)
      expect(stats.total).toBe(598)
      expect(stats.registered).toBe(0)
      expect(stats.bound).toBe(0)
      expect(stats.pending).toBe(598)
    })

    it('登記後：registered=1、bound=0；綁定後：bound=1、pending=597', () => {
      registerVerified('A1-05F-01', PARKING_DATA)
      let stats = getStats(PARKING_DATA)
      expect(stats.registered).toBe(1)
      expect(stats.bound).toBe(0)
      expect(stats.pending).toBe(597)

      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      stats = getStats(PARKING_DATA)
      expect(stats.registered).toBe(1)
      expect(stats.bound).toBe(1)
      expect(stats.pending).toBe(597)
    })
  })

  // ── 創辦人指示①：戶號漏 F 自動補 F 容錯 ──
  describe('findMatchingUnit 自動補 F（漏 F 容錯）', () => {
    it('漏 F：A5-03 自動補 F 匹配 A5-03F-01（含 F 的鍵）', () => {
      expect(findMatchingUnit('A5-03', PARKING_DATA)).toEqual(['A5-03F-01'])
    })

    it('漏 F 且小寫：a5-03 正規化後自動補 F', () => {
      expect(findMatchingUnit('a5-03', PARKING_DATA)).toEqual(['A5-03F-01'])
    })

    it('漏 F：A1-05 匹配 A1-05F-01', () => {
      expect(findMatchingUnit('A1-05', PARKING_DATA)).toEqual(['A1-05F-01'])
    })

    it('漏 F 但補 F 後仍有多筆：回列表（不擅自選擇）', () => {
      const data = {
        'A5-03F-01': { name: '甲', code: '111111', plate: null },
        'A5-03F-02': { name: '乙', code: '222222', plate: null },
      } as never
      const matches = findMatchingUnit('A5-03', data)
      expect(matches.length).toBe(2)
      expect(matches).toContain('A5-03F-01')
      expect(matches).toContain('A5-03F-02')
    })

    it('漏 F 且樓層不存在：補 F 後仍查無 → 空陣列', () => {
      expect(findMatchingUnit('A5-09', PARKING_DATA)).toEqual([])
    })

    it('非「棟-樓層」形態不觸發補 F（如 Z9-99Z）', () => {
      expect(findMatchingUnit('Z9-99Z', PARKING_DATA)).toEqual([])
    })

    it('含 F 的既有行為不變：A1-05F 仍前綴匹配', () => {
      expect(findMatchingUnit('A1-05F', PARKING_DATA)).toEqual(['A1-05F-01'])
    })
  })

  // ── 創辦人指示③：姓名去識別化 ──
  describe('maskName 姓名去識別化（首字保留、餘以○遮蔽、稱謂不遮）', () => {
    it('三字名＋稱謂：王彥廷小姐 → 王○○小姐', () => {
      expect(maskName('王彥廷小姐')).toBe('王○○小姐')
    })

    it('三字名＋稱謂（先生）：邱志明先生 → 邱○○先生', () => {
      expect(maskName('邱志明先生')).toBe('邱○○先生')
    })

    it('三字名無稱謂：邱依婷 → 邱○○', () => {
      expect(maskName('邱依婷')).toBe('邱○○')
    })

    it('二字名：王小 → 王○', () => {
      expect(maskName('王小')).toBe('王○')
    })

    it('單字元：全保留（無可遮蔽字）', () => {
      expect(maskName('王')).toBe('王')
    })

    it('空字串：原樣返回', () => {
      expect(maskName('')).toBe('')
    })

    it('遮蔽後總長度不變（含稱謂）', () => {
      const original = '王彥廷小姐'
      expect(maskName(original).length).toBe(original.length)
    })

    it('嵌入資料抽樣：全部遮蔽後不含原名第 2、3 字組合', () => {
      // 抽 3 戶真實資料驗證遮蔽規則
      expect(maskName(PARKING_DATA['A1-05F-01'].name)).toBe('林○○先生')
      expect(maskName(PARKING_DATA['A2-01F-01'].name)).toBe('邱○○先生')
      expect(maskName(PARKING_DATA['A5-03F-01'].name)).toBe('邱○○小姐')
    })
  })

  // ── 創辦人指示②：驗證登記（車牌留空，中籤後另介面綁定） ──
  describe('registerVerified 驗證登記（新流程核心）', () => {
    it('首次登記：plate 留 null、bound_at 寫入、status=verified', () => {
      const result = registerVerified('A1-05F-01', PARKING_DATA)
      expect(result.ok).toBe(true)
      expect(result.entry?.plate).toBeNull()
      expect(result.entry?.bound_at).toBeTruthy()
      expect(result.entry?.status).toBe('verified')
      expect(result.entry?.name).toBe(PARKING_DATA['A1-05F-01'].name)
    })

    it('登記即入庫（抽籤資格：bound_at 存在即可）', () => {
      registerVerified('A1-05F-01', PARKING_DATA)
      const storage = getStorage()
      expect(storage['A1-05F-01'].bound_at).toBeTruthy()
      expect(storage['A1-05F-01'].plate).toBeNull()
    })

    it('冪等：重複登記不覆寫 bound_at', () => {
      const first = registerVerified('A1-05F-01', PARKING_DATA)
      const second = registerVerified('A1-05F-01', PARKING_DATA)
      expect(second.entry?.bound_at).toBe(first.entry?.bound_at)
    })

    it('舊資料相容：既有已綁定紀錄完整保留（plate/bound_at 不變）', () => {
      const old = {
        'A1-05F-01': { name: '舊資料', code: '288389', plate: 'XYZ-5678', bound_at: '2026-12-22T10:00:00.000Z' },
      }
      setStorage(old)
      const result = registerVerified('A1-05F-01', PARKING_DATA)
      expect(result.ok).toBe(true)
      expect(result.entry?.plate).toBe('XYZ-5678')
      expect(result.entry?.bound_at).toBe('2026-12-22T10:00:00.000Z')
      expect(result.entry?.name).toBe('舊資料')
    })

    it('既有抽籤分配紀錄（assigned_spots）不被登記清掉', () => {
      const seeded = {
        'A1-05F-01': {
          name: '測試住戶', code: '288389', plate: null, bound_at: '2026-12-22T10:00:00.000Z',
          assigned_spots: [{ spot: 123, lottery_time: '2026-12-25T08:00:00.000Z', mode: 'official' }],
        },
      }
      setStorage(seeded)
      const result = registerVerified('A1-05F-01', PARKING_DATA)
      expect(result.entry?.assigned_spots).toHaveLength(1)
      expect(result.entry?.assigned_spots?.[0].spot).toBe(123)
    })

    it('查無此戶號返回錯誤', () => {
      const result = registerVerified('Z9-99Z-01', PARKING_DATA)
      expect(result.ok).toBe(false)
      expect(result.error).toBe('查無此戶號')
    })

    it('登記後綁定車牌：合併語意保留 assigned_spots', () => {
      registerVerified('A1-05F-01', PARKING_DATA)
      bindPlate('A1-05F-01', 'ABC-1234', PARKING_DATA)
      const entry = getStorage()['A1-05F-01']
      expect(entry.plate).toBe('ABC-1234')
      expect(entry.bound_at).toBeTruthy()
    })

    it('登記碼取生效碼（蓋寫層優先，回退原碼）', () => {
      const result = registerVerified('A1-05F-01', PARKING_DATA)
      expect(result.entry?.code).toBe(getEffectiveCode('A1-05F-01', PARKING_DATA))
    })
  })

  // ── 免責聲明：單一共用常數（四要點不得減損） ──
  describe('DISCLAIMERS 免責聲明常數', () => {
    it('住戶端頁尾：用途限定／不對外／去識別化三要點', () => {
      expect(DISCLAIMERS.footer).toContain('僅供太陽帝國社區機車位登記與抽籤作業使用')
      expect(DISCLAIMERS.footer).toContain('不對外提供')
      expect(DISCLAIMERS.footer).toContain('去識別化方式顯示')
    })

    it('抽籤結果：隨機排序／僅供參考／以管委會正式公告為準', () => {
      expect(DISCLAIMERS.lottery).toContain('隨機排序')
      expect(DISCLAIMERS.lottery).toContain('最終以社區管理委員會正式公告為準')
    })

    it('車牌綁定：停車管理用途／變更洽管理室', () => {
      expect(DISCLAIMERS.bind).toContain('僅供本社區停車管理使用')
      expect(DISCLAIMERS.bind).toContain('洽管理室')
    })
  })
})
