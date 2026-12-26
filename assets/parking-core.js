// ============================================================
// 太陽帝國社區 - 停車驗證核心邏輯（共用模組）
// ============================================================
// 單一事實來源（Single Source of Truth）：
//   index.html（住戶端）與 admin/assets/admin-logic.js（抽籤彩排）
//   共同引用本模組的 verifyCode / bindPlate / findMatchingUnit /
//   registerVerified / maskName / formatPlate / getEffectiveCode。
//   parking-logic.ts 為 vitest 純邏輯鏡像；tests/code-overrides-contract.test.ts
//   以原始碼契約測試鎖定三者關鍵行為一致（誤差視為缺陷）。
// 純資料 + localStorage，無 DOM 依賴；載入順序：本檔 → 頁面腳本。
// ============================================================

const PARKING_CORE_STORAGE_KEY = 'parking_bindings';
const PARKING_CORE_OVERRIDES_KEY = 'parking_code_overrides';

// 免責聲明單一共用常數（創辦人裁定：文字集中、三處引用、四要點不得減損：
// 用途限定／不對外提供／去識別化顯示／以管委會正式公告為準）
// parking-logic.ts 鏡像同名常數；契約測試鎖定兩者文字逐字一致。
const PARKING_CORE_DISCLAIMERS = {
  // a) 住戶端頁尾
  footer: '本系統蒐集之戶號、姓名與車牌資料，僅供太陽帝國社區機車位登記與抽籤作業使用，不對外提供；公開頁面之姓名均以去識別化方式顯示。',
  // b) 抽籤結果公布區／MD 匯出
  lottery: '本抽籤結果由系統隨機排序產生，僅供作業參考，最終以社區管理委員會正式公告為準，如有疑義由管委會解釋。',
  // c) 車牌綁定介面
  bind: '車牌資料僅供本社區停車管理使用，綁定後如需變更請洽管理室。'
};

// 生效碼 = 管理員蓋寫層（整批重發）優先，回退資料原碼
function getEffectiveCode(unit_no, _data) {
  let overrides = {};
  try { overrides = JSON.parse(localStorage.getItem(PARKING_CORE_OVERRIDES_KEY) || '{}'); } catch (e) { overrides = {}; }
  return overrides[unit_no] || (_data && _data[unit_no] && _data[unit_no].code) || null;
}

function readBindings() {
  let storage = {};
  try { storage = JSON.parse(localStorage.getItem(PARKING_CORE_STORAGE_KEY) || '{}'); } catch (e) { storage = {}; }
  return storage;
}

// 驗證住戶驗證碼（與 parking-logic.ts verifyCode 同款；比對生效碼）
// 回傳 { ok: true } 或 { ok: false, error: '查無此戶號' | '驗證碼錯誤' }
function coreVerifyCode(unit_no, code, data) {
  const entry = data[unit_no];
  if (!entry) return { ok: false, error: '查無此戶號' };
  const effective = getEffectiveCode(unit_no, data);
  if (effective !== null && code.length === 5 && '0' + code === effective) return { ok: true }; // 前導 0 寬容（2026-12-26 核決）：5 位輸入補前導 0 再比一次（全庫碼皆 6 位，唯一對應）
  if (effective === null || effective !== code) return { ok: false, error: '驗證碼錯誤' };
  return { ok: true };
}

// 戶號輸入容錯（與 parking-logic.ts findMatchingUnit 同款）：
//   1) exact 鍵命中 → 單一匹配
//   2) 前綴匹配（如 A1-05F → A1-05F-01）
//   3) 自動補 F：輸入形如「棟-樓層數字」（如 A5-03）且無匹配時，以前綴 A5-03F- 重試
// 回傳匹配鍵陣列（0 / 1 / 多筆；多筆由呼叫端列出供選擇）
function findMatchingUnit(unit_no, data) {
  const normalized = normalizeUnitNoCore(unit_no);
  if (data[normalized]) return [normalized];
  let matches = Object.keys(data).filter(k => k.startsWith(normalized + '-'));
  if (matches.length > 0) return matches;
  // 自動補 F：僅當輸入形如「棟-樓層數字」（A5-03 / B3-12）且首輪無匹配
  if (/^[A-Z]\d-\d{2}$/.test(normalized)) {
    matches = Object.keys(data).filter(k => k.startsWith(normalized + 'F-'));
  }
  return matches;
}

// 戶號正規化（與 parking-logic.ts normalizeUnitNo 同款：去空白＋大寫）
function normalizeUnitNoCore(unit_no) {
  return String(unit_no || '').trim().toUpperCase();
}

// 姓名去識別化（與 parking-logic.ts maskName 同款）：
//   首字保留、其餘以「○」遮蔽；尾端稱謂（先生／小姐）不遮蔽。
//   例：王彥廷小姐 → 王○○小姐；邱依婷 → 邱○○
function maskName(name) {
  if (!name) return name;
  const m = String(name).match(/^(.*?)(先生|小姐)$/);
  const core = m ? m[1] : String(name);
  const suffix = m ? m[2] : '';
  if (core.length === 0) return String(name);
  return core[0] + '○'.repeat(core.length - 1) + suffix;
}

// 驗證登記（新流程：完成驗證即登記完成，車牌留空，待中籤後另行綁定）
//   - 首次登記：寫入 { name, code, plate: null, bound_at, status: 'verified' }
//   - 既有登記（含舊版已綁定資料）：完全保留原紀錄（冪等，不覆寫 bound_at／plate）
// 回傳 { ok: true, entry } 或 { ok: false, error }
function coreRegisterVerified(unit_no, data) {
  if (!data[unit_no]) return { ok: false, error: '查無此戶號' };
  const storage = readBindings();
  if (storage[unit_no]) return { ok: true, entry: storage[unit_no] }; // 冪等：保留既有
  const entry = {
    plate: null,
    name: data[unit_no].name,
    code: getEffectiveCode(unit_no, data),
    bound_at: new Date().toISOString(),
    status: 'verified'
  };
  storage[unit_no] = entry;
  localStorage.setItem(PARKING_CORE_STORAGE_KEY, JSON.stringify(storage));
  return { ok: true, entry: entry };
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

// 綁定車牌（格式化比照住戶端 index.html：去連字號後依長度補回）
//   合併語意：既有登記的 assigned_spots／assigned_spot／status／test_mode 保留
//   （中籤戶另介面綁車牌不得清掉抽籤分配紀錄）；plate/name/code/bound_at 更新。
// 回傳 { ok: true, entry } 或 { ok: false, error: '查無此戶號' | '請輸入有效車牌' }
function coreBindPlate(unit_no, plate, data) {
  if (!data[unit_no]) return { ok: false, error: '查無此戶號' };
  const formatted = formatPlate(plate);
  if (!formatted) return { ok: false, error: '請輸入有效車牌' };
  const storage = readBindings();
  const prev = storage[unit_no] || {};
  const binding = Object.assign({}, prev, {
    plate: formatted,
    name: data[unit_no].name,
    code: getEffectiveCode(unit_no, data),
    bound_at: new Date().toISOString()
  });
  storage[unit_no] = binding;
  localStorage.setItem(PARKING_CORE_STORAGE_KEY, JSON.stringify(storage));
  return { ok: true, entry: binding };
}

// 掛載到全域（非 module 模式，供兩頁共同使用）
window.ParkingCore = {
  verifyCode: coreVerifyCode,
  bindPlate: coreBindPlate,
  registerVerified: coreRegisterVerified,
  findMatchingUnit: findMatchingUnit,
  normalizeUnitNo: normalizeUnitNoCore,
  maskName: maskName,
  formatPlate: formatPlate,
  getEffectiveCode: getEffectiveCode,
  DISCLAIMERS: PARKING_CORE_DISCLAIMERS,
  STORAGE_KEY: PARKING_CORE_STORAGE_KEY,
  OVERRIDES_KEY: PARKING_CORE_OVERRIDES_KEY
};
