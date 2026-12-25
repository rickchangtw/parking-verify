/**
 * 管理員後台核心邏輯 - admin-logic.js
 * 功能：認證檢查、儀表板、戶籍管理、車牌管理、審計日誌、設定
 * 資料來源：localStorage['parking_bindings'], localStorage['parking_audit_log'], PARKING_DATA (內嵌)
 */

// ============================================================
// 常數與型別定義
// ============================================================
const STORAGE_KEY_BINDINGS = 'parking_bindings';
const STORAGE_KEY_AUDIT = 'parking_audit_log';
const STORAGE_KEY_CODE_OVERRIDES = 'parking_code_overrides';
const SESSION_KEY_AUTH = 'admin_auth';
const SESSION_KEY_LOGIN_TIME = 'admin_login_time';
const SESSION_TIMEOUT_MS = 24 * 60 * 60 * 1000; // 24 小時

const AUDIT_TYPES = {
  VERIFY_SUCCESS: 'verify_success',
  VERIFY_FAILED: 'verify_failed',
  PLATE_BOUND: 'plate_bound',
  PLATE_UNBOUND: 'plate_unbound',
  CODE_REGENERATED: 'code_regenerated',
  CODE_REVOKED: 'code_revoked',
  ADMIN_LOGIN: 'admin_login',
  EXPORT_DATA: 'export_data',
  LOTTERY_RUN: 'lottery_run',
  LOTTERY_EXCLUDED: 'lottery_excluded',
};

const AUDIT_TYPE_LABELS = {
  [AUDIT_TYPES.VERIFY_SUCCESS]: '驗證成功',
  [AUDIT_TYPES.VERIFY_FAILED]: '驗證失敗',
  [AUDIT_TYPES.PLATE_BOUND]: '車牌綁定',
  [AUDIT_TYPES.PLATE_UNBOUND]: '車牌解除',
  [AUDIT_TYPES.CODE_REGENERATED]: '驗證碼重發',
  [AUDIT_TYPES.CODE_REVOKED]: '驗證碼廢止',
  [AUDIT_TYPES.ADMIN_LOGIN]: '管理員登入',
  [AUDIT_TYPES.EXPORT_DATA]: '資料匯出',
  [AUDIT_TYPES.LOTTERY_RUN]: '抽籤執行',
  [AUDIT_TYPES.LOTTERY_EXCLUDED]: '抽籤排除車位',
};

// PARKING_DATA 會從 index.html 注入，這裡定義介面
/** @type {Record<string, {name:string, code:string, status:string, plate:string|null}>} */
let PARKING_DATA = window.PARKING_DATA || {};

// 狀態管理
let state = {
  currentTab: 'dashboard',
  households: {
    filter: { building: '', floor: '', status: '', keyword: '' },
    sort: { key: 'unit_no', dir: 'asc' },
    page: 1,
    pageSize: 30,
    filteredData: [],
  },
  plates: {
    filter: { keyword: '', status: '' },
    page: 1,
    pageSize: 30,
    filteredData: [],
  },
  audit: {
    filter: { type: '', date: '', keyword: '' },
    page: 1,
    pageSize: 50,
    filteredData: [],
  },
  syncInterval: 10000,
  syncTimer: null,
  broadcastChannel: null,
};

// ============================================================
// 工具函數
// ============================================================
function $(selector, root = document) { return root.querySelector(selector); }
function $$(selector, root = document) { return Array.from(root.querySelectorAll(selector)); }

function formatDateTime(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  return d.toLocaleString('zh-TW', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).replace(/\//g, '-');
}

function formatDateOnly(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  return d.toLocaleDateString('zh-TW', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-');
}

function generateId() {
  return crypto.randomUUID();
}

function getStorage() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_BINDINGS) || '{}'); }
  catch { return {}; }
}
// 資料遷移：支援舊版 assigned_spot 單一值 轉換為新版 assigned_spots 陣列
(function migrateStorageFormat() {
  const raw = localStorage.getItem(STORAGE_KEY_BINDINGS);
  if (!raw) return;
  let storage = JSON.parse(raw);
  let changed = false;
  for (const unit of Object.keys(storage)) {
    if (storage[unit].assigned_spot && !storage[unit].assigned_spots) {
      // 將舊的單一 assigned_spot 轉換為 assigned_spots 陣列
      storage[unit].assigned_spots = [
        { spot: storage[unit].assigned_spot, lottery_time: storage[unit].lottery_time || '', mode: storage[unit].lottery_mode || 'official' }
      ];
      delete storage[unit].assigned_spot;
      changed = true;
    }
    // 確保 assigned_spots 為陣列
    if (storage[unit].assigned_spots && !Array.isArray(storage[unit].assigned_spots)) {
      storage[unit].assigned_spots = [{ spot: storage[unit].assigned_spots, lottery_time: '', mode: 'official' }];
      changed = true;
    }
  }
  if (changed) localStorage.setItem(STORAGE_KEY_BINDINGS, JSON.stringify(storage));
})();

function setStorage(data) {
  localStorage.setItem(STORAGE_KEY_BINDINGS, JSON.stringify(data));
}

// ============================================================
// 驗證碼蓋寫層（整批重發）：overrides 存 localStorage，住戶端驗證同步讀取
// ============================================================
function getCodeOverrides() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_CODE_OVERRIDES) || '{}'); }
  catch { return {}; }
}

function setCodeOverrides(map) {
  localStorage.setItem(STORAGE_KEY_CODE_OVERRIDES, JSON.stringify(map));
  broadcastUpdate('codes');
}

// 生效碼 = 蓋寫層優先，回退 PARKING_DATA 原碼
function getEffectiveCode(unit_no) {
  const overrides = getCodeOverrides();
  return overrides[unit_no] || (PARKING_DATA[unit_no] && PARKING_DATA[unit_no].code) || '';
}

function getAuditLog() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY_AUDIT) || '[]'); }
  catch { return []; }
}

function setAuditLog(log) {
  localStorage.setItem(STORAGE_KEY_AUDIT, JSON.stringify(log));
}

function addAuditEntry(type, unit_no, operator = 'admin', metadata = {}) {
  const log = getAuditLog();
  log.unshift({
    id: generateId(),
    type,
    unit_no,
    operator,
    timestamp: new Date().toISOString(),
    metadata,
  });
  // 限制大小（約 5 萬筆）
  if (log.length > 50000) log.length = 50000;
  setAuditLog(log);
  broadcastUpdate('audit');
}

function broadcastUpdate(type) {
  if (state.broadcastChannel) {
    state.broadcastChannel.postMessage({ type, timestamp: Date.now() });
  }
}

function showToast(message, type = 'info') {
  let container = document.querySelector('.toast-container');
  if (!container) {
    container = document.createElement('div');
    container.className = 'toast-container';
    document.body.appendChild(container);
  }
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const icons = {
    success: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>',
    error: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
  };
  toast.innerHTML = `${icons[type] || icons.info}<span class="toast-message">${message}</span><button class="toast-close" aria-label="關閉">&times;</button>`;
  const closeBtn = toast.querySelector('.toast-close');
  const removeToast = () => {
    toast.classList.add('toastLeaving');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  };
  closeBtn.onclick = removeToast;
  container.appendChild(toast);
  setTimeout(removeToast, 5000);
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.showModal();
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.close();
}

// ============================================================
// 認證檢查
// ============================================================
function checkAuth() {
  const authed = sessionStorage.getItem(SESSION_KEY_AUTH) === 'true';
  const loginTime = parseInt(sessionStorage.getItem(SESSION_KEY_LOGIN_TIME) || '0');
  const now = Date.now();
  
  // 檢查 Session 逾時開關是否啟用
  const timeoutEnabled = localStorage.getItem('session_timeout_enabled') !== 'false';
  
  if (!authed || (timeoutEnabled && now - loginTime > SESSION_TIMEOUT_MS)) {
    sessionStorage.removeItem(SESSION_KEY_AUTH);
    sessionStorage.removeItem(SESSION_KEY_LOGIN_TIME);
    window.location.href = 'index.html';
    return false;
  }
  // 更新活動時間
  sessionStorage.setItem(SESSION_KEY_LOGIN_TIME, now.toString());
  return true;
}

function logout() {
  sessionStorage.removeItem(SESSION_KEY_AUTH);
  sessionStorage.removeItem(SESSION_KEY_LOGIN_TIME);
  window.location.href = 'index.html';
}

// ============================================================
// 儀表板
// ============================================================
function loadDashboard() {
  const storage = getStorage();
  const auditLog = getAuditLog();
  const total = Object.keys(PARKING_DATA).length;
  const boundCount = Object.values(storage).filter(e => e.plate).length;
  const verifiedCount = Object.keys(storage).length;
  const pendingCount = total - verifiedCount;
  const progress = total > 0 ? Math.round((verifiedCount / total) * 100) : 0;
  
  // 今日新增驗證
  const today = new Date().toDateString();
  const todayCount = auditLog.filter(e => 
    e.type === AUDIT_TYPES.VERIFY_SUCCESS && new Date(e.timestamp).toDateString() === today
  ).length;
  
  // 更新統計卡片
  $('#statTotal').textContent = total.toLocaleString();
  $('#statVerified').textContent = verifiedCount.toLocaleString();
  $('#statBound').textContent = boundCount.toLocaleString();
  $('#statPending').textContent = pendingCount.toLocaleString();
  $('#statProgress').textContent = `${progress}%`;
  $('#progressFill').style.width = `${progress}%`;
  $('#progressFill').parentElement.setAttribute('aria-valuenow', progress);
  $('#statToday').textContent = todayCount.toLocaleString();
  
  // 最近活動（最新 10 筆）
  const recentActivities = auditLog.slice(0, 10);
  renderActivityList(recentActivities);
  
  // 建築群分布
  renderBuildingDistribution();
}

function renderActivityList(activities) {
  const container = $('#activityList');
  if (!activities.length) {
    container.innerHTML = '<div class="loading-placeholder">暫無活動記錄</div>';
    return;
  }
  container.innerHTML = activities.map(a => `
    <div class="activity-item ${a.type}">
      <div class="activity-icon">
        ${getActivityIcon(a.type)}
      </div>
      <div class="activity-content">
        <div class="activity-main">
          <span class="activity-type">${AUDIT_TYPE_LABELS[a.type] || a.type}</span>
          <span class="activity-unit">${a.unit_no}</span>
        </div>
        <div class="activity-meta">
          <span class="activity-operator">${a.operator}</span>
          <span class="activity-time">${formatDateTime(a.timestamp)}</span>
        </div>
      </div>
    </div>
  `).join('');
}

function getActivityIcon(type) {
  const icons = {
    verify_success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>',
    verify_failed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    plate_bound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="1" y="4" width="22" height="16" rx="2"/><path d="M1 10h22"/></svg>',
    plate_unbound: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/></svg>',
    code_regenerated: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 11-2.12-9.36L23 10"/></svg>',
    admin_login: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"/></svg>',
    export_data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/></svg>',
  };
  return icons[type] || icons.verify_success;
}

function renderBuildingDistribution() {
  const storage = getStorage();
  const container = $('#buildingDist');
  
  // 統計各建築群
  const buildingStats = {};
  for (const unit_no of Object.keys(PARKING_DATA)) {
    const building = unit_no.split('-')[0]; // A1, A2, B1, C1 等
    const area = building[0]; // A, B, C
    if (!buildingStats[area]) buildingStats[area] = { total: 0, verified: 0, bound: 0 };
    buildingStats[area].total++;
    if (storage[unit_no]) {
      buildingStats[area].verified++;
      if (storage[unit_no].plate) buildingStats[area].bound++;
    }
  }
  
  const areas = ['A', 'B', 'C'];
  container.innerHTML = areas.map(area => {
    const s = buildingStats[area] || { total: 0, verified: 0, bound: 0 };
    const pct = s.total > 0 ? Math.round((s.verified / s.total) * 100) : 0;
    return `
      <div class="building-row">
        <span class="building-label">${area} 區</span>
        <div class="building-bar">
          <div class="building-fill ${area.toLowerCase()}" style="width: ${pct}%"></div>
        </div>
        <span class="building-stats">${s.verified} / ${s.total}</span>
      </div>
    `;
  }).join('');
}

// ============================================================
// 戶籍管理
// ============================================================
function loadHouseholds() {
  applyHouseholdFilters();
  renderHouseholdTable();
  renderPagination('pagination', state.households.page, getTotalPages(state.households), (p) => {
    state.households.page = p;
    renderHouseholdTable();
  });
}

function applyHouseholdFilters() {
  const { building, floor, status, keyword } = state.households.filter;
  const storage = getStorage();
  
  state.households.filteredData = Object.entries(PARKING_DATA)
    .map(([unit_no, data]) => {
      const binding = storage[unit_no];
      let rowStatus = 'pending';
      if (binding && binding.plate) rowStatus = 'bound';
      else if (binding) rowStatus = 'verified';
      
      // 樓層提取 (如 A1-05F-01 -> 05F)
      const floorMatch = unit_no.match(/-(.+?)-\d+$/);
      const floorLabel = floorMatch ? floorMatch[1] : '';
      const buildingLabel = unit_no.split('-')[0];
      
      return {
        unit_no,
        name: data.name,
        code: getEffectiveCode(unit_no),
        plate: binding?.plate || '',
        status: rowStatus,
        verified_at: binding?.bound_at || '', // 實際上是綁定時間
        bound_at: binding?.bound_at || '',
        building: buildingLabel,
        floor: floorLabel,
        // 抽籤車位：支援多次抽籤，顯示所有車位編號
        assigned_spots: (binding?.assigned_spots || []).map(a => a.spot.toString().padStart(3, '0')).join(', ') || '',
        assigned_spot: binding?.assigned_spot ? binding.assigned_spot.padStart(3, '0') : '',
        lottery_time: binding?.lottery_time || '',
      };
    })
    .filter(row => {
      if (building && row.building !== building) return false;
      if (floor && row.floor !== floor) return false;
      if (status && row.status !== status) return false;
      if (keyword) {
        const kw = keyword.toLowerCase();
        if (!row.unit_no.toLowerCase().includes(kw) && 
            !row.name.toLowerCase().includes(kw) &&
            !row.plate.toLowerCase().includes(kw)) {
          return false;
        }
      }
      return true;
    });
  
  // 排序
  const { key, dir } = state.households.sort;
  state.households.filteredData.sort((a, b) => {
    let av = a[key], bv = b[key];
    if (typeof av === 'string') { av = av.toLowerCase(); bv = bv.toLowerCase(); }
    if (av < bv) return dir === 'asc' ? -1 : 1;
    if (av > bv) return dir === 'asc' ? 1 : -1;
    return 0;
  });
  
  // 更新樓層選單
  updateFloorOptions(building);
  
  // 更新筆數顯示
  $('#resultsCount').textContent = `共 ${state.households.filteredData.length} 筆`;
}

function updateFloorOptions(selectedBuilding) {
  const floorSelect = $('#filterFloor');
  const floors = new Set();
  for (const unit_no of Object.keys(PARKING_DATA)) {
    const b = unit_no.split('-')[0];
    if (!selectedBuilding || b === selectedBuilding) {
      const m = unit_no.match(/-(.+?)-\d+$/);
      if (m) floors.add(m[1]);
    }
  }
  const currentValue = floorSelect.value;
  floorSelect.innerHTML = '<option value="">全部樓層</option>' + 
    Array.from(floors).sort().map(f => `<option value="${f}">${f}</option>`).join('');
  if (floors.has(currentValue)) floorSelect.value = currentValue;
}

function renderHouseholdTable() {
  const tbody = $('#householdsTbody');
  const { filteredData, page, pageSize } = state.households;
  
  // pageSize = 0 表示顯示全部
  const pageData = pageSize === 0 ? filteredData : filteredData.slice((page - 1) * pageSize, page * pageSize);

  if (!pageData.length) {
    tbody.innerHTML = '<tr class="loading-row"><td colspan="8">無符合資料</td></tr>';
    return;
  }

  tbody.innerHTML = pageData.map(row => `
    <tr data-unit="${row.unit_no}">
      <td><code>${row.unit_no}</code></td>
      <td>${row.name}</td>
      <td>${row.building}</td>
      <td>${row.floor}</td>
      <td><span class="badge badge-${row.status}">${getStatusLabel(row.status)}</span></td>
      <td class="code-cell">
        <span class="code-value" data-code="${row.code}" data-masked="true">******</span>
        <button class="btn btn-ghost btn-sm code-toggle" data-unit="${row.unit_no}" aria-label="顯示/隱藏驗證碼">顯示</button>
      </td>
      <td>${formatDateTime(row.verified_at)}</td>
      <td>${formatDateTime(row.bound_at)}</td>
      <td class="spots-cell">${row.assigned_spots ? `<span class="spot-badge">${row.assigned_spots}</span>` : '—'}</td>
      <td>
        <div class="action-group">
          ${row.status === 'bound' ? `
            <button class="action-btn" data-action="unbind" data-unit="${row.unit_no}" aria-label="解除車牌綁定" title="解除綁定">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/></svg>
            </button>
          ` : ''}
          ${row.status !== 'pending' ? `
            <button class="action-btn" data-action="viewCode" data-unit="${row.unit_no}" aria-label="檢視驗證碼" title="檢視驗證碼">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            </button>
          ` : ''}
        </div>
      </td>
    </tr>
  `).join('');
  
  // 綁定事件
  tbody.querySelectorAll('[data-action="unbind"]').forEach(btn => {
    btn.onclick = () => confirmUnbind(btn.dataset.unit);
  });
  tbody.querySelectorAll('[data-action="viewCode"]').forEach(btn => {
    btn.onclick = () => openCodeModal(btn.dataset.unit);
  });
  tbody.querySelectorAll('.code-toggle').forEach(btn => {
    btn.onclick = () => toggleCodeDisplay(btn);
  });
}

function getStatusLabel(status) {
  const labels = { pending: '待驗證', verified: '已驗證', bound: '已綁車牌' };
  return labels[status] || status;
}

function getTotalPages(stateObj) {
  // pageSize = 0 表示顯示全部
  if (stateObj.pageSize === 0) return 1;
  return Math.ceil(stateObj.filteredData.length / stateObj.pageSize) || 1;
}

function renderPagination(containerId, currentPage, totalPages, onPageChange) {
  const container = document.getElementById(containerId);
  if (totalPages <= 1) { container.innerHTML = ''; return; }
  
  let html = '';
  // 首頁
  html += `<button class="page-btn" data-page="1" ${currentPage === 1 ? 'disabled' : ''} aria-label="第一頁"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/><line x1="5" y1="6" x2="5" y2="18"/></svg></button>`;
  // 上一頁
  html += `<button class="page-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''} aria-label="上一頁"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg></button>`;
  
  // 頁碼
  const maxVisible = 5;
  let start = Math.max(1, currentPage - Math.floor(maxVisible / 2));
  let end = Math.min(totalPages, start + maxVisible - 1);
  if (end - start + 1 < maxVisible) start = Math.max(1, end - maxVisible + 1);
  
  if (start > 1) {
    html += '<button class="page-btn" data-page="1">1</button>';
    if (start > 2) html += '<span class="page-ellipsis">…</span>';
  }
  for (let i = start; i <= end; i++) {
    html += `<button class="page-btn ${i === currentPage ? 'active' : ''}" data-page="${i}">${i}</button>`;
  }
  if (end < totalPages) {
    if (end < totalPages - 1) html += '<span class="page-ellipsis">…</span>';
    html += `<button class="page-btn" data-page="${totalPages}">${totalPages}</button>`;
  }
  
  // 下一頁
  html += `<button class="page-btn" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''} aria-label="下一頁"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg></button>`;
  // 尾頁
  html += `<button class="page-btn" data-page="${totalPages}" ${currentPage === totalPages ? 'disabled' : ''} aria-label="最後一頁"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/><line x1="19" y1="6" x2="19" y2="18"/></svg></button>`;
  
  container.innerHTML = html;
  container.querySelectorAll('.page-btn:not(.active):not(:disabled)').forEach(btn => {
    btn.onclick = () => onPageChange(parseInt(btn.dataset.page));
  });
}

// 戶籍篩選事件
function setupHouseholdFilters() {
  // 從 localStorage 恢復每頁筆數設定
  const savedPageSize = localStorage.getItem('household_page_size');
  if (savedPageSize !== null) {
    state.households.pageSize = parseInt(savedPageSize);
    $('#pageSizeSelect').value = savedPageSize;
  }

  $('#filterBuilding').onchange = () => {
    state.households.filter.building = $('#filterBuilding').value;
    state.households.filter.floor = ''; // 重置樓層
    state.households.page = 1;
    loadHouseholds();
  };
  $('#filterFloor').onchange = () => {
    state.households.filter.floor = $('#filterFloor').value;
    state.households.page = 1;
    loadHouseholds();
  };
  $('#filterStatus').onchange = () => {
    state.households.filter.status = $('#filterStatus').value;
    state.households.page = 1;
    loadHouseholds();
  };
  let keywordDebounce;
  $('#filterKeyword').oninput = (e) => {
    clearTimeout(keywordDebounce);
    keywordDebounce = setTimeout(() => {
      state.households.filter.keyword = e.target.value;
      state.households.page = 1;
      loadHouseholds();
    }, 300);
  };

  // 每頁筆數選擇（含「顯示全部」）
  $('#pageSizeSelect').onchange = (e) => {
    state.households.pageSize = parseInt(e.target.value);
    state.households.page = 1;
    localStorage.setItem('household_page_size', state.households.pageSize.toString());
    loadHouseholds();
  };

  // 排序
  $$('#householdsTable th[data-sort]').forEach(th => {
    th.onclick = () => {
      const key = th.dataset.sort;
      if (state.households.sort.key === key) {
        state.households.sort.dir = state.households.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.households.sort.key = key;
        state.households.sort.dir = 'asc';
      }
      // 更新排序圖示
      $$('#householdsTable th[data-sort]').forEach(t => t.classList.remove('sort-asc', 'sort-desc'));
      th.classList.add(state.households.sort.dir === 'asc' ? 'sort-asc' : 'sort-desc');
      loadHouseholds();
    };
  });
}

// 匯出 CSV
function exportHouseholdsCSV() {
  const { filteredData } = state.households;
  if (!filteredData.length) { showToast('無資料可匯出', 'warning'); return; }
  
  const rows = [['戶號', '姓名', '建築群', '樓層', '狀態', '驗證碼', '驗證時間', '綁定時間']];
  for (const row of filteredData) {
    rows.push([row.unit_no, row.name, row.building, row.floor, getStatusLabel(row.status), row.code, row.verified_at, row.bound_at]);
  }
  downloadCSV(rows, `households_${formatDateOnly(new Date().toISOString())}.csv`);
  addAuditEntry(AUDIT_TYPES.EXPORT_DATA, 'ALL', 'admin', { type: 'households', count: filteredData.length });
  showToast(`已匯出 ${filteredData.length} 筆資料`, 'success');
}

// 驗證碼顯示切換
function toggleCodeDisplay(btn) {
  const unit = btn.dataset.unit;
  const row = btn.closest('tr');
  const codeEl = row.querySelector('.code-value');
  const isMasked = codeEl.dataset.masked === 'true';
  if (isMasked) {
    codeEl.textContent = codeEl.dataset.code;
    codeEl.dataset.masked = 'false';
    btn.textContent = '隱藏';
  } else {
    codeEl.textContent = '******';
    codeEl.dataset.masked = 'true';
    btn.textContent = '顯示';
  }
}

// 開啟驗證碼彈窗
function openCodeModal(unit_no) {
  const storage = getStorage();
  const data = PARKING_DATA[unit_no];
  const binding = storage[unit_no];
  if (!data) return;
  
  $('#codeModalUnit').textContent = unit_no;
  $('#codeModalName').textContent = data.name;
  $('#codeModalValue').textContent = '******';
  $('#codeModalValue').dataset.code = getEffectiveCode(unit_no);
  $('#codeModalValue').dataset.masked = 'true';
  $('#toggleCodeBtn').textContent = '顯示';
  $('#toggleCodeBtn').onclick = () => toggleCodeModal();
  $('#copyCodeBtn').onclick = () => copyCodeModal();
  openModal('codeModal');
}

function toggleCodeModal() {
  const el = $('#codeModalValue');
  const btn = $('#toggleCodeBtn');
  if (el.dataset.masked === 'true') {
    el.textContent = el.dataset.code;
    el.dataset.masked = 'false';
    btn.textContent = '隱藏';
  } else {
    el.textContent = '******';
    el.dataset.masked = 'true';
    btn.textContent = '顯示';
  }
}

function copyCodeModal() {
  const el = $('#codeModalValue');
  const code = el.dataset.code;
  navigator.clipboard.writeText(code).then(() => {
    showToast('驗證碼已複製', 'success');
  });
}

// 確認解除綁定
function confirmUnbind(unit_no) {
  const storage = getStorage();
  const binding = storage[unit_no];
  if (!binding || !binding.plate) return;
  
  $('#confirmModalMsg').textContent = `確定要解除 ${unit_no} (${binding.name}) 的車牌綁定 ${binding.plate} 嗎？解除後住戶可重新綁定。`;
  $('#confirmOk').onclick = () => doUnbind(unit_no);
  openModal('confirmModal');
}

function doUnbind(unit_no) {
  const storage = getStorage();
  const binding = storage[unit_no];
  if (!binding) return;
  
  const oldPlate = binding.plate;
  delete storage[unit_no];
  setStorage(storage);
  
  addAuditEntry(AUDIT_TYPES.PLATE_UNBOUND, unit_no, 'admin', { plate: oldPlate });
  broadcastUpdate('bindings');
  showToast(`已解除 ${unit_no} 的車牌綁定`, 'success');
  closeModal('confirmModal');
  loadHouseholds();
  loadPlates();
  loadDashboard();
}

// ============================================================
// 車牌綁定管理
// ============================================================
function loadPlates() {
  applyPlateFilters();
  $('#platesTbody').dataset.loading = 'true';
  renderPlateTable();
  renderPagination('platesPagination', state.plates.page, getTotalPages(state.plates), (p) => {
    state.plates.page = p;
    $('#platesTbody').dataset.loading = 'true';
    renderPlateTable();
  });
}

function applyPlateFilters() {
  const { keyword, status } = state.plates.filter;
  const storage = getStorage();
  
  // 先建立所有戶號的車牌狀態
  const allData = Object.entries(PARKING_DATA).map(([unit_no, data]) => {
    const binding = storage[unit_no];
    let plateStatus = 'unbound';
    let plate = '';
    if (binding && binding.plate) {
      plate = binding.plate;
      plateStatus = 'bound';
    }
    return { unit_no, name: data.name, plate, status: plateStatus, bound_at: binding?.bound_at || '', assigned_spots: (binding?.assigned_spots || []).map(a => a.spot.toString().padStart(3, '0')).join(', ') || '' };
  });
  
  // 檢測衝突
  const plateMap = {};
  for (const row of allData) {
    if (row.plate) {
      if (!plateMap[row.plate]) plateMap[row.plate] = [];
      plateMap[row.plate].push(row.unit_no);
    }
  }
  const conflictPlates = new Set(Object.entries(plateMap).filter(([, units]) => units.length > 1).map(([p]) => p));
  
  // 標記衝突
  for (const row of allData) {
    if (conflictPlates.has(row.plate)) row.status = 'conflict';
  }
  
  state.plates.filteredData = allData.filter(row => {
    if (status && row.status !== status) return false;
    if (keyword) {
      const kw = keyword.toLowerCase();
      if (!row.unit_no.toLowerCase().includes(kw) &&
          !row.name.toLowerCase().includes(kw) &&
          !row.plate.toLowerCase().includes(kw)) {
        return false;
      }
    }
    return true;
  });
  
  $('#platesCount').textContent = `共 ${state.plates.filteredData.length} 筆`;
}

function renderPlateTable() {
  const tbody = $('#platesTbody');
  const { filteredData, page, pageSize } = state.plates;
  const start = (page - 1) * pageSize;
  const pageData = filteredData.slice(start, start + pageSize);

  if (!pageData.length) {
    tbody.innerHTML = '<tr class="loading-row"><td colspan="7">無符合資料</td></tr>';
    return;
  }

  // 顯示載入骨架屏（首次渲染時）
  if (tbody.dataset.loading === 'true') {
  tbody.innerHTML = Array.from({ length: 5 }, () => `
    <tr class="skeleton-row">
      <td><div class="skeleton skeleton-text"></div></td>
      <td><div class="skeleton skeleton-text"></div></td>
      <td><div class="skeleton skeleton-text"></div></td>
      <td><div class="skeleton skeleton-badge"></div></td>
      <td><div class="skeleton skeleton-text"></div></td>
      <td></td>
    </tr>
  `).join('');
  // 短暫延遲後渲染真實資料，提供視覺反饋（setTimeout 相容性優於 requestAnimationFrame）
  setTimeout(() => { tbody.dataset.loading = 'false'; renderPlateTable(); }, 0);
  return;
  }
  
  tbody.innerHTML = pageData.map(row => `
    <tr data-unit="${row.unit_no}" class="${row.status === 'conflict' ? 'conflict-row' : ''}">
      <td><code>${row.unit_no}</code></td>
      <td>${row.name}</td>
      <td>${row.plate || '<span style="color:var(--text-disabled)">—</span>'}</td>
      <td><span class="badge badge-${row.status}">${getPlateStatusLabel(row.status)}</span></td>
      <td>${formatDateTime(row.bound_at)}</td>
      <td class="spots-cell">${row.assigned_spots ? `<span class="spot-badge">${row.assigned_spots}</span>` : '—'}</td>
      <td>
        <div class="action-group">
          ${row.status === 'bound' || row.status === 'conflict' ? `
            <button class="action-btn danger" data-action="unbind" data-unit="${row.unit_no}" aria-label="解除車牌綁定" title="解除綁定">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/></svg>
            </button>
          ` : ''}
        </div>
      </td>
    </tr>
  `).join('');
  
  tbody.querySelectorAll('[data-action="unbind"]').forEach(btn => {
    btn.onclick = () => confirmUnbind(btn.dataset.unit);
  });
}

function getPlateStatusLabel(status) {
  const labels = { bound: '已綁定', unbound: '未綁定', conflict: '衝突' };
  return labels[status] || status;
}

// 車牌篩選事件
function setupPlateFilters() {
  let keywordDebounce;
  $('#filterPlate').oninput = (e) => {
    clearTimeout(keywordDebounce);
    keywordDebounce = setTimeout(() => {
      state.plates.filter.keyword = e.target.value;
      state.plates.page = 1;
      loadPlates();
    }, 300);
  };
  $('#filterPlateStatus').onchange = () => {
    state.plates.filter.status = $('#filterPlateStatus').value;
    state.plates.page = 1;
    loadPlates();
  };
}

// 匯出車牌名冊
function exportPlatesCSV() {
  const { filteredData } = state.plates;
  if (!filteredData.length) { showToast('無資料可匯出', 'warning'); return; }
  
  const rows = [['戶號', '姓名', '車牌', '狀態', '綁定時間']];
  for (const row of filteredData) {
    rows.push([row.unit_no, row.name, row.plate, getPlateStatusLabel(row.status), row.bound_at]);
  }
  downloadCSV(rows, `plates_${formatDateOnly(new Date().toISOString())}.csv`);
  addAuditEntry(AUDIT_TYPES.EXPORT_DATA, 'ALL', 'admin', { type: 'plates', count: filteredData.length });
  showToast(`已匯出 ${filteredData.length} 筆車牌資料`, 'success');
}

// 檢測衝突
function checkConflicts() {
  const storage = getStorage();
  const plateMap = {};
  for (const [unit_no, binding] of Object.entries(storage)) {
    if (binding.plate) {
      if (!plateMap[binding.plate]) plateMap[binding.plate] = [];
      plateMap[binding.plate].push({ unit_no, name: binding.name });
    }
  }
  const conflicts = Object.entries(plateMap).filter(([, units]) => units.length > 1);
  
  if (!conflicts.length) {
    showToast('未偵測到車牌衝突', 'success');
    return;
  }
  
  let msg = `偵測到 ${conflicts.length} 組車牌衝突：\n`;
  for (const [plate, units] of conflicts) {
    msg += `• ${plate}: ${units.map(u => `${u.unit_no}(${u.name})`).join(', ')}\n`;
  }
  showToast(msg, 'warning');
  // 切換到車牌分頁並篩選衝突
  switchTab('plates');
  $('#filterPlateStatus').value = 'conflict';
  state.plates.filter.status = 'conflict';
  state.plates.page = 1;
  loadPlates();
}

// ============================================================
// 審計日誌
// ============================================================
function loadAudit() {
  applyAuditFilters();
  $('#auditTbody').dataset.loading = 'true';
  renderAuditTable();
  renderPagination('auditPagination', state.audit.page, getTotalPages(state.audit), (p) => {
    state.audit.page = p;
    $('#auditTbody').dataset.loading = 'true';
    renderAuditTable();
  });
}

function applyAuditFilters() {
  const { type, date, keyword } = state.audit.filter;
  const log = getAuditLog();
  
  state.audit.filteredData = log.filter(entry => {
    if (type && entry.type !== type) return false;
    if (date && entry.timestamp.split('T')[0] !== date) return false;
    if (keyword) {
      const kw = keyword.toLowerCase();
      if (!entry.unit_no.toLowerCase().includes(kw) &&
          !entry.operator.toLowerCase().includes(kw) &&
          !JSON.stringify(entry.metadata).toLowerCase().includes(kw)) {
        return false;
      }
    }
    return true;
  });
  
  $('#auditCount').textContent = `共 ${state.audit.filteredData.length} 筆`;
}

function renderAuditTable() {
  const tbody = $('#auditTbody');
  const { filteredData, page, pageSize } = state.audit;
  const start = (page - 1) * pageSize;
  const pageData = filteredData.slice(start, start + pageSize);

  if (!pageData.length) {
    tbody.innerHTML = '<tr class="loading-row"><td colspan="5">無符合記錄</td></tr>';
    return;
  }

  // 顯示載入骨架屏（首次渲染時）
  if (tbody.dataset.loading === 'true') {
    tbody.innerHTML = Array.from({ length: 5 }, () => `
      <tr class="skeleton-row">
        <td><div class="skeleton skeleton-text"></div></td>
        <td><div class="skeleton skeleton-badge"></div></td>
        <td><div class="skeleton skeleton-text"></div></td>
        <td><div class="skeleton skeleton-text"></div></td>
        <td><div class="skeleton skeleton-text skeleton-wide"></div></td>
      </tr>
    `).join('');
    // 短暫延遲後渲染真實資料，提供視覺反饋（setTimeout 相容性優於 requestAnimationFrame）
    setTimeout(() => { tbody.dataset.loading = 'false'; renderAuditTable(); }, 0);
    return;
  }

  tbody.innerHTML = pageData.map(entry => `
    <tr>
      <td>${formatDateTime(entry.timestamp)}</td>
      <td><span class="badge badge-${entry.type}">${AUDIT_TYPE_LABELS[entry.type] || entry.type}</span></td>
      <td><code>${entry.unit_no}</code></td>
      <td>${entry.operator}</td>
      <td><pre style="font-size:0.75rem; white-space:pre-wrap; margin:0;">${JSON.stringify(entry.metadata, null, 2)}</pre></td>
    </tr>
  `).join('');
}

// 審計日誌篩選事件
function setupAuditFilters() {
  $('#filterAuditType').onchange = () => {
    state.audit.filter.type = $('#filterAuditType').value;
    state.audit.page = 1;
    loadAudit();
  };
  $('#filterAuditDate').onchange = () => {
    state.audit.filter.date = $('#filterAuditDate').value;
    state.audit.page = 1;
    loadAudit();
  };
  let keywordDebounce;
  $('#filterAuditKeyword').oninput = (e) => {
    clearTimeout(keywordDebounce);
    keywordDebounce = setTimeout(() => {
      state.audit.filter.keyword = e.target.value;
      state.audit.page = 1;
      loadAudit();
    }, 300);
  };
}

// 匯出審計日誌
function exportAuditCSV() {
  const { filteredData } = state.audit;
  if (!filteredData.length) { showToast('無資料可匯出', 'warning'); return; }
  
  const rows = [['時間', '事件類型', '戶號', '操作員', '詳細資訊']];
  for (const entry of filteredData) {
    rows.push([entry.timestamp, AUDIT_TYPE_LABELS[entry.type] || entry.type, entry.unit_no, entry.operator, JSON.stringify(entry.metadata)]);
  }
  downloadCSV(rows, `audit_${formatDateOnly(new Date().toISOString())}.csv`);
  addAuditEntry(AUDIT_TYPES.EXPORT_DATA, 'ALL', 'admin', { type: 'audit', count: filteredData.length });
  showToast(`已匯出 ${filteredData.length} 筆審計記錄`, 'success');
}

// 清空審計日誌
function clearAudit() {
  $('#confirmModalMsg').textContent = '確定要清空所有審計日誌嗎？此操作無法復原。';
  $('#confirmOk').onclick = () => doClearAudit();
  openModal('confirmModal');
}

function doClearAudit() {
  setAuditLog([]);
  broadcastUpdate('audit');
  showToast('審計日誌已清空', 'success');
  closeModal('confirmModal');
  loadAudit();
  loadDashboard();
}

// ============================================================
// 設定
// ============================================================
function setupSettings() {
  // 修改密碼
  $('#changePwdBtn').onclick = () => openModal('pwdModal');
  $('#pwdCancel').onclick = () => closeModal('pwdModal');
  $('#pwdForm').onsubmit = async (e) => {
    e.preventDefault();
    const newPwd = $('#newPwd').value;
    const confirmPwd = $('#confirmPwd').value;
    if (newPwd !== confirmPwd) { showToast('兩次輸入的密碼不一致', 'error'); return; }
    if (newPwd.length < 8) { showToast('密碼至少 8 字元', 'error'); return; }
    
    const hash = await sha256(newPwd);
    // 更新登入頁的雜湊：寫入 localStorage，登入頁 (index.html) 讀取同一 origin 的 localStorage 即可生效
    localStorage.setItem('admin_password_hash', hash);
    showToast('密碼已更新，下次登入生效', 'success');
    closeModal('pwdModal');
    $('#pwdForm').reset();
  };
  
  // 同步間隔
  $('#syncInterval').onchange = (e) => {
    state.syncInterval = parseInt(e.target.value);
    localStorage.setItem('sync_interval_ms', state.syncInterval.toString());
    startSync();
    showToast(`同步間隔已設為 ${state.syncInterval / 1000} 秒`, 'success');
    broadcastUpdate('settings');
  };
  
  // 審計保留期（這裡僅記錄設定，實際清理由定期任務執行）
    $('#auditRetention').onchange = (e) => {
      localStorage.setItem('audit_retention_days', e.target.value);
      showToast(`審計日誌保留期已設為 ${e.target.value} 天`, 'success');
      broadcastUpdate('settings');
    };

    // Session 逾時開關
    $('#sessionTimeoutToggle').onchange = (e) => {
      const enabled = e.target.checked;
      localStorage.setItem('session_timeout_enabled', enabled.toString());
      showToast(enabled ? 'Session 逾時自動登出已啟用' : 'Session 逾時自動登出已停用', 'success');
      broadcastUpdate('settings');
    };

    // 重置所有綁定
  $('#resetAllBtn').onclick = () => {
    $('#confirmModalMsg').textContent = '⚠️ 危險操作：將清除所有車牌綁定與驗證狀態（審計日誌保留）。確定要繼續嗎？';
    $('#confirmOk').onclick = () => doResetAll();
    openModal('confirmModal');
  };
  
  // 清空審計日誌（設定頁）
  $('#clearAuditConfirmBtn').onclick = clearAudit;
  
  // 讀取已儲存設定
  const savedRetention = localStorage.getItem('audit_retention_days');
  if (savedRetention) $('#auditRetention').value = savedRetention;
  const savedInterval = localStorage.getItem('sync_interval_ms');
  if (savedInterval) {
    $('#syncInterval').value = savedInterval;
    state.syncInterval = parseInt(savedInterval);
  }
  // Session 逾時開關預設開啟
  const timeoutEnabled = localStorage.getItem('session_timeout_enabled') !== 'false';
  $('#sessionTimeoutToggle').checked = timeoutEnabled;

  // 排除車位管理：載入現值到 textarea + 儲存按鈕（僅存使用者額外排除，固定排除另行生效）
  const excludedInput = $('#excludedSpotsInput');
  const excludedBtn = $('#manageExcludedSpotsBtn');
  if (excludedInput && excludedBtn) {
    const currentExcluded = getExcludedSpotsFromStorage();
    excludedInput.value = currentExcluded.join(', ');
    excludedBtn.onclick = () => {
      const raw = excludedInput.value.trim();
      // 支援逗號、頓號、空白、換行分隔
      const spots = raw ? raw.split(/[,、\s]+/).map(s => parseInt(s, 10)).filter(s => !isNaN(s)) : [];
      const invalid = spots.filter(s => s < 1 || s > TOTAL_SPOTS);
      if (invalid.length) {
        showToast(`車位編號需在 1~${TOTAL_SPOTS} 範圍內（無效：${invalid.join(', ')}）`, 'error');
        return;
      }
      const before = getExcludedSpotsFromStorage();
      saveExcludedSpotsToStorage([...new Set(spots)]);
      const after = getExcludedSpotsFromStorage();
      const added = after.filter(s => !before.includes(s));
      const removed = before.filter(s => !after.includes(s));
      addAuditEntry(AUDIT_TYPES.LOTTERY_EXCLUDED, 'ALL', 'admin', { added, removed, total: after.length });
      showToast(after.length ? `已儲存排除清單（共 ${after.length} 筆，固定排除另行生效）` : '已清空額外排除清單', 'success');
    };
  }

  // 抽籤診斷模擬：執行模擬抽籤
  $('#runTestLotteryBtn').onclick = () => {
    const count = parseInt($('#testUserCount').value) || 100;
    if (count < 1 || count > 472) {
      showToast('請輸入 1~472 的住戶數量', 'warning');
      return;
    }
    runTestLottery(count);
  };

  // 清除測試資料
  $('#clearTestDataBtn').onclick = () => {
    $('#confirmModalMsg').textContent = '⚠️ 將清除所有標記為測試模式的模擬資料（戶號、車牌綁定、抽籤結果、審計記錄）。確定要繼續嗎？';
    $('#confirmOk').onclick = () => { clearTestData(); closeModal('confirmModal'); };
    openModal('confirmModal');
  };

  // 重置為正式環境
  $('#resetToProductionBtn').onclick = () => {
    $('#confirmModalMsg').textContent = '⚠️ 危險操作：將清除所有資料（包括正式登記與綁定資料），恢復空白正式環境。確定要繼續嗎？';
    $('#confirmOk').onclick = () => { resetToProduction(); closeModal('confirmModal'); };
    openModal('confirmModal');
  };
}

function doResetAll() {
  setStorage({});
  addAuditEntry(AUDIT_TYPES.CODE_REVOKED, 'ALL', 'admin', { action: 'reset_all_bindings' });
  broadcastUpdate('bindings');
  showToast('所有綁定資料已重置', 'success');
  closeModal('confirmModal');
  loadHouseholds();
  loadPlates();
  loadDashboard();
}

// ============================================================
// SHA-256 雜湊
// ============================================================
async function sha256(str) {
  const encoder = new TextEncoder();
  const data = encoder.encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// ============================================================
// CSV 下載
// ============================================================
function downloadCSV(rows, filename) {
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ============================================================
// 分頁切換
// ============================================================
function switchTab(tabName) {
  // 更新分頁按鈕
  $$('.tab-btn').forEach(btn => {
    const isActive = btn.dataset.tab === tabName;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive);
  });
  // 更新面板
  $$('.tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  state.currentTab = tabName;
  
  // 載入對應資料
  if (tabName === 'dashboard') loadDashboard();
  else if (tabName === 'households') loadHouseholds();
  else if (tabName === 'plates') loadPlates();
  else if (tabName === 'audit') loadAudit();
  else if (tabName === 'settings') { /* 設定頁無需額外載入 */ }
}

// ============================================================
// 跨分頁同步
// ============================================================
function startSync() {
  // 清除舊定時器
  if (state.syncTimer) clearInterval(state.syncTimer);
  
  // BroadcastChannel 監聽
  if (!state.broadcastChannel) {
    state.broadcastChannel = new BroadcastChannel('parking_admin_sync');
    state.broadcastChannel.onmessage = (e) => {
      if (e.data.type === 'bindings') {
        // 重新載入當前分頁資料
        if (state.currentTab === 'dashboard') loadDashboard();
        else if (state.currentTab === 'households') loadHouseholds();
        else if (state.currentTab === 'plates') loadPlates();
        else if (state.currentTab === 'audit') loadAudit();
        updateSyncStatus('connected');
      } else if (e.data.type === 'audit') {
        if (state.currentTab === 'dashboard') loadDashboard();
        else if (state.currentTab === 'audit') loadAudit();
      } else if (e.data.type === 'settings') {
        // 同步間隔、審計保留期、Session 逾時等設定變更
        const savedInterval = localStorage.getItem('sync_interval_ms');
        if (savedInterval) {
          $('#syncInterval').value = savedInterval;
          state.syncInterval = parseInt(savedInterval);
        }
        const savedRetention = localStorage.getItem('audit_retention_days');
        if (savedRetention) $('#auditRetention').value = savedRetention;
        const savedTimeout = localStorage.getItem('session_timeout_enabled');
        if (savedTimeout !== null) $('#sessionTimeoutToggle').checked = savedTimeout !== 'false';
        startSync();
        updateSyncStatus('connected');
      }
    };
  }
  
  // 定期同步（作為備援）
  state.syncTimer = setInterval(() => {
    // localStorage 變更無法直接偵測，這裡單純觸發重新讀取
    // 實際上 BroadcastChannel 已經處理跨分頁通知
    updateSyncStatus('connected');
  }, state.syncInterval);
  
  updateSyncStatus('connected');
}

function updateSyncStatus(status) {
  const el = $('#syncStatus');
  if (!el) return;
  const indicator = el.querySelector('.sync-indicator');
  const text = el.querySelector('span:last-child');
  indicator.className = 'sync-indicator ' + (status === 'connected' ? 'connected' : status === 'error' ? 'error' : '');
  text.textContent = status === 'connected' ? '已同步' : status === 'syncing' ? '同步中...' : '同步失敗';
}

// ============================================================
// 抽籤功能
// ============================================================
// 預設不參加抽籤的車位編號（固定排除）：
// - 335~342 號：專用幾車位 (8 個)
// - 33~37 號：保留幾車位 (5 個)
// - 109 號：塗銷幾車位 (1 個)
const FIXED_EXCLUDED_SPOTS = [335, 336, 337, 338, 339, 340, 341, 342, 33, 34, 35, 36, 37, 109];

// 從 localStorage 讀取使用者新增的排除車號（以逗號分隔的字串）
function getExcludedSpotsFromStorage() {
  const stored = localStorage.getItem('parking_lottery_excluded');
  if (!stored) return [];
  return stored.split(',').map(s => parseInt(s.trim())).filter(s => !isNaN(s));
}

// 儲存使用者新增的排除車號到 localStorage
function saveExcludedSpotsToStorage(excluded) {
  localStorage.setItem('parking_lottery_excluded', excluded.filter(s => s > 0).join(','));
}

function runLottery() {
  const storage = getStorage();
  const verifiedUnits = Object.keys(storage).filter(u => storage[u].plate && storage[u].bound_at);
  
  if (verifiedUnits.length === 0) {
    showToast('沒有已綁車牌的住戶，無法抽籤', 'warning');
    return;
  }
  
  // 產生 001~486 的車位編號
  const totalSpots = 486;
  const allSpots = [];
  for (let i = 1; i <= totalSpots; i++) {
    allSpots.push(i);
  }
  
  // 合併固定排除 + 使用者新增排除
  const fixedExcluded = FIXED_EXCLUDED_SPOTS;
  const userExcluded = getExcludedSpotsFromStorage();
  const allExcluded = [...new Set([...fixedExcluded, ...userExcluded])].sort((a, b) => a - b);
  
  // 多回合抽籤：蒐集歷回合已分配的車位（跨戶唯一，同一車位不重複發放）
  const assignedSpotSet = new Set();
  for (const u of Object.keys(storage)) {
    for (const a of (storage[u].assigned_spots || [])) assignedSpotSet.add(parseInt(a.spot, 10));
    if (storage[u].assigned_spot) assignedSpotSet.add(parseInt(storage[u].assigned_spot, 10));
  }
  const previouslyAssignedCount = [...assignedSpotSet].filter(s => !allExcluded.includes(s)).length;
  
  // 過濾掉排除的車位 + 歷回合已分配的車位
  const availableSpots = allSpots.filter(s => !allExcluded.includes(s) && !assignedSpotSet.has(s));
  
  if (availableSpots.length === 0) {
    showToast('所有車位都已被排除或已分配，無法抽籤', 'error');
    return;
  }
  
  // 檢查已綁車輛戶數是否超過可用車位
  const availableCount = verifiedUnits.length;
  if (availableCount > availableSpots.length) {
    showToast(`已綁車牌住戶數 (${availableCount}) 超過可用車位數 (${availableSpots.length})，請先解除部分綁定或調整排除設定`, 'error');
    return;
  }
  
  // Shuffle available spots using Fisher-Yates (隨機打亂)
  // 簡易洗牌：使用 Math.random sort
  const shuffled = [...availableSpots].sort(() => Math.random() - 0.5);
  
  // Assign spots to verified units
  const results = [];
  for (let i = 0; i < availableCount; i++) {
    const unit = verifiedUnits[i];
    const spot = shuffled[i];
    results.push({
      unit_no: unit,
      name: PARKING_DATA[unit]?.name || '未知',
      plate: storage[unit].plate,
      assigned_spot: spot.toString().padStart(3, '0'),  // 格式化為 001, 002, etc.
      timestamp: new Date().toISOString()
    });
    
    // Store assignment in localStorage (支援多次抽籤，累積車位)
    if (!storage[unit]) storage[unit] = {};
    if (!storage[unit].assigned_spots) storage[unit].assigned_spots = [];
    storage[unit].assigned_spots.push({ 
      spot: spot, 
      lottery_time: new Date().toISOString(), 
      mode: 'official'
    });
    // 同步最後一次抽中的車位給向後相容的 assigned_spot 欄位
    storage[unit].assigned_spot = spot.toString().padStart(3, '0');
    storage[unit].lottery_time = new Date().toISOString();
  }
  
  setStorage(storage);
  broadcastUpdate('bindings');
  
  // 記錄抽籤審計
  addAuditEntry(AUDIT_TYPES.LOTTERY_RUN, 'ALL', 'admin', { 
    count: results.length, 
    method: 'random_assignment',
    excluded_count: allExcluded.length,
    excluded_list: allExcluded.slice(0, 20).concat(allExcluded.length > 20 ? [`... 共 ${allExcluded.length} 個`] : []),
    previously_assigned_count: previouslyAssignedCount,
    available_after_exclusion: availableSpots.length
  });
  
  // 顯示結果 Modal
  showLotteryResults(results);
  
  // 回傳結果供後續處理
  return results;
}

// ... (其餘函數保持不變)

function showLotteryResults(results) {
  // 建立抽籤結果彈窗
  let modal = document.getElementById('lotteryModal');
  if (!modal) {
    const modalHTML = `
      <dialog id="lotteryModal" class="modal" role="dialog" aria-modal="true" aria-labelledby="lotteryModalTitle">
        <div class="modal-backdrop"></div>
        <div class="modal-content modal-lg">
          <header class="modal-header">
            <h2 id="lotteryModalTitle">抽籤結果</h2>
            <button class="icon-btn" id="lotteryModalClose" aria-label="關閉">&times;</button>
          </header>
          <div class="modal-body">
            <div class="lottery-summary">
              <p>共抽出 <strong>${results.length}</strong> 戶分配結果</p>
            </div>
            <table class="data-table lottery-table">
              <thead>
                <tr>
                  <th>戶號</th>
                  <th>姓名</th>
                  <th>車牌</th>
                  <th>分配車位</th>
                  <th>時間</th>
                </tr>
              </thead>
              <tbody id="lotteryResultsBody"></tbody>
            </table>
            <div class="modal-actions" style="margin-top: 1rem;">
              <button class="btn btn-secondary" id="copyResultsBtn">複製結果</button>
              <button class="btn btn-primary" id="closeLotteryModal">關閉</button>
            </div>
          </div>
        </div>
      </dialog>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    modal = document.getElementById('lotteryModal');
  }
  
  // Fill results
  const tbody = document.getElementById('lotteryResultsBody');
  tbody.innerHTML = results.map(r => `
    <tr>
      <td><code>${r.unit_no}</code></td>
      <td>${r.name}</td>
      <td>${r.plate}</td>
      <td><code>${r.assigned_spot}</code></td>
      <td>${formatDateTime(r.timestamp)}</td>
    </tr>
  `).join('');
  
  // Setup event handlers
  document.getElementById('lotteryModalClose').onclick = () => modal.close();
  document.getElementById('closeLotteryModal').onclick = () => modal.close();
  
  document.getElementById('copyResultsBtn').onclick = () => {
    const text = results.map(r => 
      `${r.unit_no}\t${r.name}\t${r.plate}\t${r.assigned_spot}`
    ).join('\n');
    navigator.clipboard.writeText(text).then(() => {
      showToast('結果已複製到剪貼簿', 'success');
    });
  };
  
  modal.showModal();
  
  // Re-bind events after modal creation
  modal.querySelector('.modal-backdrop').onclick = () => modal.close();
  modal.querySelector('#lotteryModalClose').onclick = () => modal.close();
}

function publishLotteryToDiscourse(results) {
  // 將抽籤結果格式化為 Markdown
  let md = '# 機車位抽籤結果\n\n';
  md += `抽籤執行時間：${formatDateTime(new Date().toISOString())}\n\n`;
  md += '## 分配結果\n\n';
  md += '| 戶號 | 姓名 | 車牌 | 分配車位 |\n';
  md += '|------|------|------|----------|\n';
  
  for (const r of results) {
    md += `| ${r.unit_no} | ${r.name} | ${r.plate} | ${r.assigned_spot} |\n`;
  }
  
  md += `\n---\n此結果由系統自動生成，供社區內部參考。\n`;
  
  return md;
}

// ============================================================
// 整批重發驗證碼：全庫重新生成 6 位碼（唯一、與舊碼不同），寫入蓋寫層
// ============================================================
function generateUniqueCode(usedSet) {
  for (;;) {
    const arr = new Uint32Array(6);
    (self.crypto || window.crypto).getRandomValues(arr);
    let code = '';
    for (let i = 0; i < 6; i++) code += (arr[i] % 10).toString();
    if (!usedSet.has(code)) { usedSet.add(code); return code; }
  }
}

function regenerateAllCodes() {
  if (!confirm('確定要整批重發全部驗證碼嗎？\n\n· 全部住戶的舊驗證碼立即失效\n· 紙本通知單（QR＋驗證碼）須全部重印重發\n· 此動作會記錄稽核日誌')) return;
  
  const overrides = getCodeOverrides();
  const usedSet = new Set();
  // 全庫現行生效碼一律列入已用集合，保證新碼全庫唯一且不與任何舊碼相同
  for (const unit of Object.keys(PARKING_DATA)) usedSet.add(getEffectiveCode(unit));
  
  let count = 0;
  for (const unit of Object.keys(PARKING_DATA)) {
    overrides[unit] = generateUniqueCode(usedSet);
    count++;
  }
  setCodeOverrides(overrides);
  
  addAuditEntry(AUDIT_TYPES.CODE_REGENERATED, 'ALL', 'admin', { batch: true, count });
  loadHouseholds();
  showToast(`已整批重發 ${count} 筆驗證碼，請重印通知單`, 'success');
}

// ============================================================ // 初始化
// ============================================================
function init() {
  // 檢查認證
  if (!checkAuth()) return;
  
  // 記錄管理員登入審計
  addAuditEntry(AUDIT_TYPES.ADMIN_LOGIN, 'ADMIN', 'admin');
  
  // 綁定分頁切換
  $$('.tab-btn').forEach(btn => {
    btn.onclick = () => switchTab(btn.dataset.tab);
  });
  
  // 登出
  $('#logoutBtn').onclick = logout;
  
  // 重新整理
  $('#refreshBtn').onclick = () => {
    if (state.currentTab === 'dashboard') loadDashboard();
    else if (state.currentTab === 'households') loadHouseholds();
    else if (state.currentTab === 'plates') loadPlates();
    else if (state.currentTab === 'audit') loadAudit();
    showToast('資料已重新整理', 'success');
  };
  
  // 匯出全部
  $('#exportAllBtn').onclick = () => {
    const storage = getStorage();
    const rows = [['戶號', '姓名', '驗證碼', '車牌', '狀態', '驗證時間', '綁定時間']];
    for (const [unit_no, data] of Object.entries(PARKING_DATA)) {
      const binding = storage[unit_no];
      let status = 'pending';
      if (binding && binding.plate) status = 'bound';
      else if (binding) status = 'verified';
      rows.push([unit_no, data.name, data.code, binding?.plate || '', status, '', binding?.bound_at || '']);
    }
    downloadCSV(rows, `all_data_${formatDateOnly(new Date().toISOString())}.csv`);
    addAuditEntry(AUDIT_TYPES.EXPORT_DATA, 'ALL', 'admin', { type: 'all', count: rows.length - 1 });
    showToast(`已匯出全部 ${rows.length - 1} 筆資料`, 'success');
  };

  // 啟動抽籤
  $('#startLotteryBtn').onclick = async () => {
    if (confirm('確定要執行抽籤嗎？這會隨機分配車位給已綁車牌的住戶，並記錄抽籤審計。')) {
      showToast('正在執行抽籤...', 'info');
      const results = runLottery();
    }
  };

  // 整批重發驗證碼
  $('#regenCodesBtn').onclick = regenerateAllCodes;
  
  // 匯出戶籍
  $('#exportHouseholdsBtn').onclick = exportHouseholdsCSV;
  
  // 匯出車牌
  $('#exportPlatesBtn').onclick = exportPlatesCSV;
  
  // 匯出審計
  $('#exportAuditBtn').onclick = exportAuditCSV;
  
  // 清空審計
  $('#clearAuditBtn').onclick = clearAudit;
  
  // 檢測衝突
  $('#checkConflictsBtn').onclick = checkConflicts;
  
  // 關閉彈窗
  $$('.modal .icon-btn, #codeModalClose, #confirmCancel, #pwdCancel').forEach(btn => {
    btn.onclick = () => {
      const modal = btn.closest('dialog');
      if (modal) closeModal(modal.id);
    };
  });
  // 點擊遮罩層關閉彈窗：綁定在 .modal-backdrop 上（相容 Safari/WebKit，原生 ::backdrop 不會傳播 click 事件）
  $$('dialog.modal').forEach(modal => {
    const backdrop = modal.querySelector('.modal-backdrop');
    if (backdrop) {
      backdrop.onclick = () => modal.close();
    }
  });
  
  // 設定各分頁篩選
  setupHouseholdFilters();
  setupPlateFilters();
  setupAuditFilters();
  setupSettings();
  
  // 啟動同步
  startSync();
  
  // 預設載入儀表板
  loadDashboard();

  // 檢查殘留測試資料
  checkTestDataRemnant();
}

// 啟動
document.addEventListener('DOMContentLoaded', init);

// 頁面卸載前清理
window.addEventListener('beforeunload', () => {
  if (state.syncTimer) clearInterval(state.syncTimer);
  if (state.broadcastChannel) state.broadcastChannel.close();
});
// ============================================================
// Excluded spot management
// ============================================================

// Fixed excluded spots (private, reserved, scrapped): 335-342, 33-37, 109

// ============================================================
// 抽籤診斷模擬
// ============================================================

const TEST_MODE_KEY = 'parking_test_mode_records';
const TOTAL_SPOTS = 486;

// 產生模擬已綁車牌住戶資料（比照正式流程）
function generateTestUsers(count) {
  const units = Object.keys(PARKING_DATA);
  // 隨機抽樣：確保測試資料分布在各建築棟
  const shuffled = [...units].sort(() => Math.random() - 0.5);
  const selected = shuffled.slice(0, count);
  const storage = getStorage();
  const now = new Date().toISOString();

  selected.forEach((unit, idx) => {
    const plate = `TEST-${String(idx + 1).padStart(4, '0')}`;
    storage[unit] = {
      code: PARKING_DATA[unit].code,
      verified_at: now,
      plate: plate,
      bound_at: now,
      test_mode: true
    };
  });

  setStorage(storage);

  // 記錄測試資料索引（為了清除時能精確刪除）
  const testRecords = JSON.parse(localStorage.getItem(TEST_MODE_KEY) || '[]');
  testRecords.push({ count, units: selected, timestamp: now });
  localStorage.setItem(TEST_MODE_KEY, JSON.stringify(testRecords));

  return selected.length;
}

// 執行模擬抽籤並驗證（比照正式 runLottery 邏輯）
function runTestLottery(count) {
  // 先產生測試資料
  const createdCount = generateTestUsers(count);

  const storage = getStorage();
  const verifiedUnits = Object.keys(storage).filter(u => storage[u].test_mode && storage[u].plate);

  if (verifiedUnits.length === 0) {
    showToast('沒有測試住戶資料，無法執行模擬抽籤', 'warning');
    return;
  }

  // 可用車位池：486 - 14 排除車位
  const userExcluded = getExcludedSpotsFromStorage();
  const allExcluded = [...new Set([...FIXED_EXCLUDED_SPOTS, ...userExcluded])].sort((a, b) => a - b);
  const allSpots = Array.from({length: TOTAL_SPOTS}, (_, i) => i + 1);
  const availableSpots = allSpots.filter(s => !allExcluded.includes(s));

  if (verifiedUnits.length > availableSpots.length) {
    showToast(`測試住戶數 (${verifiedUnits.length}) 超過可用車位數 (${availableSpots.length})，請減少測試人數`, 'error');
    return;
  }

  // Fisher-Yates 洗牌
  const shuffled = [...availableSpots];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  // 分配車位並驗證
  const results = [];
  const assignedSet = new Set();
  let pass = true;
  const errors = [];

  verifiedUnits.forEach((unit, i) => {
    const spotNum = shuffled[i];
    const formattedSpot = String(spotNum).padStart(3, '0');
    assignedSet.add(spotNum);

    // 驗證：車位未被排除
    if (allExcluded.includes(spotNum)) {
      pass = false;
      errors.push(`${unit} 分配到排除車位 ${spotNum}`);
    }
    // 驗證：車位範圍 1~486
    if (spotNum < 1 || spotNum > 486) {
      pass = false;
      errors.push(`${unit} 車位超出範圍 ${spotNum}`);
    }
    // 驗證：車位不重複
    if (assignedSet.size !== i + 1) {
      pass = false;
      errors.push(`重複車位 ${spotNum}`);
    }

    // 寫入抽籤結果（標記為測試模式）
    if (!storage[unit].assigned_spots) storage[unit].assigned_spots = [];
    storage[unit].assigned_spots.push({ 
      spot: spotNum, 
      lottery_time: new Date().toISOString(), 
      mode: 'test'
    });
    storage[unit].lottery_time = new Date().toISOString();
    storage[unit].lottery_mode = 'test';

    results.push({
      unit_no: unit,
      name: PARKING_DATA[unit]?.name || '未知',
      plate: storage[unit].plate,
      assigned_spot: formattedSpot,
      excluded: allExcluded.includes(spotNum)
    });
  });

  setStorage(storage);
  broadcastUpdate('bindings');

  // 記錄模擬抽籤審計
  addAuditEntry(AUDIT_TYPES.LOTTERY_RUN, 'ALL', 'admin_test', {
    count: results.length,
    mode: 'test_simulation',
    excluded_count: allExcluded.length,
    excluded_list: allExcluded.join(',')
  });

  // 顯示結果
  const resultArea = $('#testResultArea');
  const resultOutput = $('#testResultOutput');
  resultArea.style.display = 'block';

  const summary = `
模擬抽籤測試報告
==================
測試住戶數：${results.length}
可用車位數：${availableSpots.length} (486 - ${allExcluded.length} 排除)
分配車位數：${assignedSet.size}
車位範圍：001 ~ 486
排除車位：${allExcluded.join(', ')}
重複檢查：${assignedSet.size === results.length ? '通過 (無重複)' : '失敗'}
排除檢查：${errors.filter(e => e.includes('排除')).length === 0 ? '通過 (無排除車位被分配)' : '失敗'}
範圍檢查：${errors.filter(e => e.includes('範圍')).length === 0 ? '通過 (全在 1~486)' : '失敗'}
整體結果：${pass ? '✅ 全部通過' : '❌ 發現錯誤'}
${errors.length > 0 ? '\n錯誤詳情：\n' + errors.join('\n') : ''}

前 10 筆分配結果：
${results.slice(0, 10).map(r => `  ${r.unit_no} ${r.name} ${r.plate} → ${r.assigned_spot}`).join('\n')}
${results.length > 10 ? `  ... 共 ${results.length} 筆` : ''}
  `.trim();

  resultOutput.textContent = summary;
  showToast(`模擬抽籤完成：${results.length} 筆，${pass ? '全部通過' : '有錯誤'}`, pass ? 'success' : 'error');

  // 寫回 dashboard 統計
  loadDashboard();
  loadHouseholds();
  loadPlates();
}

// 清除所有測試模式資料
function clearTestData() {
  const storage = getStorage();
  let removed = 0;

  for (const unit of Object.keys(storage)) {
    if (storage[unit].test_mode) {
      // 移除 assigned_spots 中的測試模式項目
      if (storage[unit].assigned_spots && Array.isArray(storage[unit].assigned_spots)) {
        const before = storage[unit].assigned_spots.length;
        storage[unit].assigned_spots = storage[unit].assigned_spots.filter(s => s.mode !== 'test');
        const removedSpots = before - storage[unit].assigned_spots.length;
        if (removedSpots > 0) removed += removedSpots;
      }
      // 如果沒有正式車位資料，刪除整個單元
      if (!storage[unit].assigned_spots || storage[unit].assigned_spots.length === 0) {
        delete storage[unit];
      } else {
        // 保留正式車位資料，移除 test_mode 標記
        delete storage[unit].test_mode;
        delete storage[unit].lottery_mode;
      }
    }
  }

  setStorage(storage);
  localStorage.removeItem(TEST_MODE_KEY);
  broadcastUpdate('bindings');
  addAuditEntry(AUDIT_TYPES.CODE_REVOKED, 'ALL', 'admin_test', { action: 'clear_test_data', removed_count: removed });

  $('#testResultArea').style.display = 'none';
  showToast(`已清除 ${removed} 筆測試資料`, 'success');
  loadDashboard();
  loadHouseholds();
  loadPlates();
}

// 重置為正式環境（清除所有資料）
function resetToProduction() {
  setStorage({});
  localStorage.removeItem(TEST_MODE_KEY);
  localStorage.removeItem('parking_lottery_excluded');
  broadcastUpdate('bindings');
  addAuditEntry(AUDIT_TYPES.CODE_REVOKED, 'ALL', 'admin_test', { action: 'reset_to_production' });

  $('#testResultArea').style.display = 'none';
  showToast('已重置為正式環境（所有資料清空）', 'success');
  loadDashboard();
  loadHouseholds();
  loadPlates();
}

// 初始化時檢查是否有殘留測試資料，提示管理員
function checkTestDataRemnant() {
  const storage = getStorage();
  const testCount = Object.keys(storage).filter(u => storage[u].test_mode).length;
  if (testCount > 0) {
    showToast(`偵測到 ${testCount} 筆測試模式資料，建議於「抽籤診斷模擬」中清除後再進行正式抽籤`, 'warning');
  }
}
