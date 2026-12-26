// Supabase 雲端設定（單一配置檔：index.html 與 admin/admin.html 共用，金鑰只需填這裡）
// 強制雲端模式：url/anonKey 留空時，前台登記/綁定功能自動停用（紅色橫幅）、後台顯示明確警告。
// 填值來源：supabase-setup.md 步驟 1（Settings → API）
window.PARKING_SUPABASE = {
  url: '',      // ← 填入 https://您的專案.supabase.co
  anonKey: ''   // ← 填入 anon public key（格式 eyJhbGciOiJ...）
};
