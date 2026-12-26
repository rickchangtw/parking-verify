// ============================================================
// 太陽帝國社區 - 停車驗證核心邏輯（共用模組）
// ============================================================
// 單一事實來源（Single Source of Truth）：
//   index.html（住戶端）與 admin/assets/admin-logic.js（抽籤彩排）
//   共同引用本模組的 verifyCode / bindPlate / formatPlate / getEffectiveCode。
//   parking-logic.ts 為 vitest 純邏輯鏡像；tests/code-overrides-contract.test.ts
//   以原始碼契約測試鎖定三者關鍵行為一致（誤差視為缺陷）。
// 純資料 + localStorage，無 DOM 依賴；載入順序：本檔 → 頁面腳本。
// ============================================================

const PARKING_CORE_STORAGE_KEY = 'parking_bindings';
const PARKING_CORE_OVERRIDES_KEY = 'parking_code_overrides';

// 生效碼 = 管理員蓋寫層（整批重發）優先，回退資料原碼
function getEffectiveCode(unit_no, _data) {
  let overrides = {};
  try { overrides = JSON.parse(localStorage.getItem(PARKING_CORE_OVERRIDES_KEY) || '{}'); } catch (e) { overrides = {}; }
  return overrides[unit_no] || (_data && _data[unit_no] && _data[unit_no].code) || null;
}

// 驗證住戶驗證碼（與 parking-logic.ts verifyCode 同款；比對生效碼）
// 回傳 { ok: true } 或 { ok: false, error: '查無此戶號' | '驗證碼錯誤' }
function coreVerifyCode(unit_no, code, data) {
  const entry = data[unit_no];
  if (!entry) return { ok: false, error: '查無此戶號' };
  const effective = getEffectiveCode(unit_no, data);
  if (effective === null || effective !== code) return { ok: false, error: '驗證碼錯誤' };
  return { ok: true };
}

// 車牌格式化（與 parking-logic.ts formatPlate 同款）
function formatPlate(plate) {
  const clean = String(plate || '').replace(/[-\s]/g, '');
  if (clean.length === 7 && /^[A-Z]{3}\d{4}$/.test(clean)) {
    return clean.slice(0, 3) + '-' + clean.slice(3);
  }
  if (clean.length === 6 && /^[A-Z]{2}\d{4}$/.test(clean)) {
    return clean.slice(0, 2) + '-' + clean.slice(2);
  }
  return clean;
}

// 綁定車牌（格式化比照住戶端 index.html：去連字號後依長度補回；
// 儲存結構比照 parking-logic.ts bindPlate；車牌唯一性由呼叫端於抽籤前檢查）
// 回傳 { ok: true, entry } 或 { ok: false, error: '查無此戶號' | '請輸入有效車牌' }
function coreBindPlate(unit_no, plate, data) {
  if (!data[unit_no]) return { ok: false, error: '查無此戶號' };
  const formatted = formatPlate(plate);
  if (!formatted) return { ok: false, error: '請輸入有效車牌' };
  const binding = {
    plate: formatted,
    name: data[unit_no].name,
    code: getEffectiveCode(unit_no, data),
    bound_at: new Date().toISOString()
  };
  let storage = {};
  try { storage = JSON.parse(localStorage.getItem(PARKING_CORE_STORAGE_KEY) || '{}'); } catch (e) { storage = {}; }
  storage[unit_no] = binding;
  localStorage.setItem(PARKING_CORE_STORAGE_KEY, JSON.stringify(storage));
  return { ok: true, entry: binding };
}

// 掛載到全域（非 module 模式，供兩頁共同使用）
window.ParkingCore = {
  verifyCode: coreVerifyCode,
  bindPlate: coreBindPlate,
  formatPlate: formatPlate,
  getEffectiveCode: getEffectiveCode,
  STORAGE_KEY: PARKING_CORE_STORAGE_KEY,
  OVERRIDES_KEY: PARKING_CORE_OVERRIDES_KEY
};
