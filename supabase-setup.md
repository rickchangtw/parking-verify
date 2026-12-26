# Supabase 接入說明（強制雲端模式）

**設計裁定（2026-12-26）：不允許單機模式。** 雲端（Supabase）為唯一資料真相來源；
`url/anonKey` 未設定或連線失敗時，前台登記/綁定一律擋下並顯示紅色橫幅，後台顯示明確警告——
絕不出現「看似登記成功、實際只存本機」的混淆。

## 1. 建立 Supabase 專案
1. 至 <https://supabase.com> 註冊帳號（免費層即可）
2. 點擊「New Project」，建立一個新專案（例如 `parking-verify`）
3. 專案建立完成後，於側邊欄「Settings」→「API」頁面，複製下列兩項：
   - **Project URL**：`https://xxx.supabase.co`
   - **anon public key**：`eyJhbGciOiJ...` (以 `anon` 開頭)

## 2. 建立資料表
在 Supabase SQL 編輯器執行下面的 SQL（一次性建表）：

```sql
create table if not exists registrations (
  unit_no text primary key,
  name text not null,
  plate text,
  bound_at timestamptz not null default now(),
  status text not null default 'verified',
  created_at timestamptz not null default now()
);

alter table registrations enable row level security;

-- 允許匿名使用者（前台 + 後台）讀寫
create policy "anon insert" on registrations for insert to anon with check (true);
create policy "anon select" on registrations for select to anon using (true);
create policy "anon update plate" on registrations for update to anon using (true) with check (true);
```

## 3. 填入金鑰（只填一處）
編輯 **`assets/supabase-config.js`**（前台 index.html 與後台 admin.html 共用此檔）：

```js
window.PARKING_SUPABASE = {
  url: 'https://您的專案.supabase.co',   // ← 貼上 Project URL
  anonKey: 'eyJhbGciOiJ...'             // ← 貼上 anon public key
};
```

## 4. 部署
將變更推送到 GitHub：
```bash
cd /Users/rickchang/.hermes/profiles/quality-auditor/cache/scratch/parking-verify
git add .
git commit -m "supabase cross-device sync"
git push   # 已授權 gh CLI，會自動推送到 rickchangtw/parking-verify
```

GitHub Pages 會自動重新部署（可能需要幾分鐘）。

## 5. 驗證
- **前台** `https://rickchangtw.github.io/parking-verify/`：登記一戶 → 顯示成功
- **後台** `.../admin/admin.html`：儀表板「已驗證」+1（跨裝置可見）
- **雲端**：Supabase「Table Editor」→ `registrations` 應看到該筆
- **金鑰未填時**：前台顯示紅色橫幅「系統設定不完整（雲端資料庫未連線），登記功能已停用」、後台顯示 Supabase 未配置警告（不允許單機模式的明確表現）

## 架構備註
- **寫入路徑（前台）**：驗證碼核對 → `pushRegistration()` 寫雲端（失敗即整筆擋下，不寫本機）→ 成功後才寫本機快取 → 顯示成功。
- **讀取路徑（前台+後台）**：頁面載入 `syncSupabaseToLocalStorage()` 拉全表合併（`bound_at` 較新者勝）→ 渲染統計。
- **車牌綁定（中籤戶）**：本機綁定 → `pushPlateBinding()` upsert 雲端 → 失敗自動回滾本機，視為未完成。
- **安全**：repo 只放 `anon key`（RLS 保護，設計為公開-safe）；service_role key 絕不入 repo。
- **舊資料**：先前的 localStorage 測試資料不會自動上傳（雲端從零開始，乾淨起點）；舊本機快取會被雲端較新資料覆蓋。