import { defineConfig, devices } from '@playwright/test'

const isCI = !!process.env.CI
// 本地用 127.0.0.1 字面值：python http.server 只綁 IPv4，webkit/firefox 把
// localhost 解析成 ::1（IPv6）會 connection refused
const baseURL = isCI ? 'https://rickchangtw.github.io/parking-verify/' : 'http://127.0.0.1:3000/'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 2 : 0,
  // 本地限 4 workers：webkit 在高並行下（macOS）測試起動會 30s timeout
  workers: isCI ? 1 : 4,
  reporter: 'html',
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'webkit',
      // 注意：不可覆寫 deviceScaleFactor 為 1——macOS 26 的 WebKit 在 dpr=1 時
      // 滑鼠事件座標錯亂（點 (640,477) 落在 (-479,1608)）；dpr=2（Desktop Safari 預設）正常
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
  ],
  webServer: {
    // python http.server（非 serve）：serve 的 cleanUrls 會把 /admin.html 剝成 /admin
    // （回根目錄住戶端頁），登入頁相對路徑 admin.html 永遠跳不到儀表板；
    // python 對目錄 301 帶尾斜線，相對路徑解析與 GitHub Pages 一致
    command: 'python3 -m http.server 3000',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: !isCI,
    timeout: 120000,
  },
})
