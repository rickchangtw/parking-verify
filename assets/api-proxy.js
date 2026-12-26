// assets/api-proxy.js — P3 共用 API 代理（住戶頁 / admin 皆可引入）
// 設計：
//   window.USE_API === false（預設）→ 一律回 null，呼叫端走 localStorage／本機核心
//   window.USE_API === true  → 打 window.API_BASE，任何失敗（網路/HTTP）回 null 降級
// 純瀏覽器 IIFE；在 Node（vitest）環境以 globalThis 取代 window 供測試掛載。
(function () {
  var w = typeof window !== 'undefined' ? window : globalThis;

  // 預設離線／快取模式；核決上線後由部署配置切為 true
  w.USE_API = false;
  w.API_BASE = 'https://sun.opc4u.shop/parking-api';

  /**
   * apiFetch(path, init) → JSON | null
   * 失敗（USE_API 關閉、網路錯誤、非 2xx、JSON 解析失敗）一律回 null，
   * 呼叫端以 null 判斷「API 不可用」並降級到 localStorage／本機核心。
   */
  w.apiFetch = async function (path, init) {
    if (w.USE_API === false) return null;
    try {
      var r = await fetch(w.API_BASE + path, init || {});
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) {
      try { console.warn('API unavailable, fallback to localStorage', e); } catch (_) {}
      return null;
    }
  };
})();
