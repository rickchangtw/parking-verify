// Supabase 雲端同步模組（強制雲端模式）
// 設計裁定（創辦人 2026-12-26）：不允許單機模式，避免「登記了卻只有本機看得到」的混淆。
//   → 未設定金鑰或連線失敗時，一律拋錯由呼叫端擋下操作並顯示明確錯誤，絕不靜默降級。
// 雲端為唯一資料真相來源；localStorage 僅作為顯示快取（pull 合併）。

const TABLE = 'registrations';
let _client = null;

export function isSupabaseConfigured() {
  return !!(
    window.PARKING_SUPABASE &&
    window.PARKING_SUPABASE.url &&
    window.PARKING_SUPABASE.anonKey &&
    window.supabase &&
    typeof window.supabase.createClient === 'function'
  );
}

function getClient() {
  if (!isSupabaseConfigured()) {
    throw new Error('SUPABASE_NOT_CONFIGURED');
  }
  if (!_client) {
    _client = window.supabase.createClient(window.PARKING_SUPABASE.url, window.PARKING_SUPABASE.anonKey);
  }
  return _client;
}

// 從雲端拉全部登記 → 依 bound_at 較新者合併進 localStorage 快取
export async function syncSupabaseToLocalStorage() {
  const supa = getClient(); // 未設定 → 拋錯
  const { data, error } = await supa.from(TABLE).select('*');
  if (error) throw new Error('SUPABASE_SELECT_FAILED: ' + error.message);
  const storage = JSON.parse(localStorage.getItem('parking_bindings') || '{}');
  for (const rec of (data || [])) {
    const unitNo = rec.unit_no;
    const cloudAt = new Date(rec.bound_at).getTime();
    const localAt = storage[unitNo] ? new Date(storage[unitNo].bound_at).getTime() : 0;
    if (localAt < cloudAt) {
      storage[unitNo] = {
        name: rec.name,
        plate: rec.plate || null,
        bound_at: rec.bound_at,
        status: rec.status || 'verified'
      };
    }
  }
  localStorage.setItem('parking_bindings', JSON.stringify(storage));
  return data || [];
}

// 登記上雲端（冪等 upsert；雲端為唯一真相）
export async function pushRegistration(unitNo, name) {
  const supa = getClient();
  const { error } = await supa.from(TABLE).upsert(
    { unit_no: unitNo, name: name, plate: null, bound_at: new Date().toISOString(), status: 'verified' },
    { onConflict: 'unit_no' }
  );
  if (error) throw new Error('SUPABASE_INSERT_FAILED: ' + error.message);
}

// 車牌綁定上雲端（upsert 保證列存在；plate 由呼叫端先格式化）
export async function pushPlateBinding(unitNo, plate, name) {
  const supa = getClient();
  const { error } = await supa.from(TABLE).upsert(
    { unit_no: unitNo, name: name || '', plate: plate, bound_at: new Date().toISOString(), status: 'verified' },
    { onConflict: 'unit_no' }
  );
  if (error) throw new Error('SUPABASE_UPDATE_FAILED: ' + error.message);
}

// 掛載到全域（module 載入副作用），供 index.html 經 window.SupabaseSync 呼叫
window.SupabaseSync = {
  isSupabaseConfigured: isSupabaseConfigured,
  syncSupabaseToLocalStorage: syncSupabaseToLocalStorage,
  pushRegistration: pushRegistration,
  pushPlateBinding: pushPlateBinding
};
