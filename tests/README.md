# 測試說明

## 執行

```bash
npx vitest run                 # 單元測試（parking-logic.ts、蓋寫層契約）
npx playwright test            # E2E（webServer 自動起 python3 -m http.server 3000）
```

## 已知陷阱（E2E 測試務必遵守）

1. **file:// 下 `type="module"` 被 CORS 擋** → 一律走 http（playwright.config webServer 自動起 `python3 -m http.server 3000`，與 GitHub Pages 行為一致）。
2. **admin 未登入會 redirect 到登入頁** → 測試用 `addInitScript` 注入 `sessionStorage.admin_auth='true'` + `admin_login_time` 後再 `goto('/admin/admin.html')`。
3. **runLottery / regenerateAllCodes 走原生 `window.confirm`** → 用 `page.on('dialog')` 自動接受（註冊順序在 click 之前）。
4. **按鈕所在分頁**：`startLotteryBtn`/`regenCodesBtn` 在「儀表板」、`exportHouseholdsBtn` 在「戶籍管理」、`excludedSpotsInput`/`manageExcludedSpotsBtn`/`runTestLotteryBtn` 在「設定」；抽籤結果 modal（#lotteryModal）開啟時會攔截後續分頁點擊，先關閉再切分頁。
5. **runTestLottery（診斷模擬）不經 confirm**，結果顯示在 `#testResultArea`（非 `#lotteryModal`）。
6. **WebKit 於本機 macOS 26 beta 滑鼠事件座標錯亂**：頁面正常載入、任何 `page.click` 皆 30s 落空（鍵盤事件正常、純斷言測試可過）；chromium + firefox 為主要覆蓋，webkit 以 `test.skip(browserName === 'webkit', ...)` 跳過，待上游修復後移除。
7. **排除車位 storage 語意**：`parking_lottery_excluded` 僅存使用者額外排除（固定 14 筆另行生效，不寫入此 key）；抽籤時合併 F+E；儲存動作記審計 `lottery_excluded`（metadata: added/removed/total）。

## 測試檔

- `parking-logic.test.ts` — parking-logic.ts 單元測試（驗證/綁定/CSV/統計）
- `code-overrides-contract.test.ts` — 蓋寫層契約（admin 寫 `parking_code_overrides` ↔ index.html 讀）
- `e2e/verification-flow.spec.ts` — 住戶端驗證流程（打線上 GitHub Pages）
- `e2e/admin-flow.spec.ts` — 管理員後台流程（登入/抽籤/重發/排除/診斷/重置）
