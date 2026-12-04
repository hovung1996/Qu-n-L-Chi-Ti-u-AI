const CATEGORIES = {
  expense: [
    'Ăn uống',
    'Nhà cửa & Điện nước',
    'Di chuyển & Xăng xe',
    'Mua sắm',
    'Sức khỏe',
    'Gia đình & Hiếu hỉ',
    'Giải trí & Du lịch',
    'Đầu tư & Tích sản',
    'Khác'
  ],
  income: [
    'Lương',
    'Thưởng',
    'Kinh doanh / Freelance',
    'Lãi đầu tư / Cổ tức',
    'Khác'
  ]
};

const METAL_OPTIONS = {
  gold: [
    { symbol: 'GOLD_NT_9999', name: 'Vàng 9999 nhẫn tròn (Ngọc Thịnh ĐN)' },
    { symbol: 'GOLD_NT_98', name: 'Vàng 98 nhẫn tròn (Ngọc Thịnh ĐN)' },
    { symbol: 'GOLD_SJC', name: 'Vàng miếng SJC 999.9 (PNJ)' },
    { symbol: 'GOLD_9999', name: 'Vàng nhẫn 999.9 (PNJ)' },
    { symbol: 'GOLD_PQ_9999', name: 'Nhẫn tròn Phú Quý 999.9' }
  ],
  silver: [
    { symbol: 'SILVER_PQ_999', name: 'Bạc thỏi Phú Quý 999' },
    { symbol: 'SILVER_999', name: 'Bạc miếng 999 (Ancarat)' }
  ]
};

const state = {
  db: {
    transactions: [],
    assets: [],
    settings: {
      usdtVndRateOverride: null,
      monthlyBudgetVnd: 0,
      goldPriceBasis: 'buy'
    },
    priceCache: { updatedAt: null, usdtVnd: 25800, coins: {}, metals: {} }
  },
  live: {
    fetchedAt: null,
    usdtVnd: 25800,
    coins: {},
    metals: {},
    sources: {}
  }
};

// Helpers
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtVnd(n) {
  const val = Math.round(Number(n) || 0);
  return val.toLocaleString('vi-VN') + ' ₫';
}

function fmtUsdt(n) {
  const val = Number(n) || 0;
  const decimals = Math.abs(val) >= 100 ? 2 : Math.abs(val) >= 1 ? 3 : 5;
  return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: decimals }) + ' USDT';
}

function fmtPct(n) {
  const val = Number(n) || 0;
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}%`;
}

async function api(path, method = 'GET', body = null) {
  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    showAuthScreen();
    throw new Error('Phiên đăng nhập hết hạn');
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || 'API error');
  }
  return res.json();
}

let authMode = 'login';
let priceTimer = null;

function showAuthScreen() {
  if (priceTimer) { clearInterval(priceTimer); priceTimer = null; }
  $('appShell').style.display = 'none';
  $('authScreen').style.display = 'flex';
  $('authError').style.display = 'none';
}

async function enterApp(username) {
  $('authScreen').style.display = 'none';
  $('appShell').style.display = 'block';
  $('userBadge').textContent = '@' + username;
  state.db = await api('/api/db');
  initSelectors();
  renderAll();
  await refreshPrices();
  if (priceTimer) clearInterval(priceTimer);
  priceTimer = setInterval(refreshPrices, 30000);
}

function getEffectiveUsdtVnd() {
  const override = Number(state.db.settings?.usdtVndRateOverride);
  if (override > 0) return override;
  return Number(state.live?.usdtVnd || state.db.priceCache?.usdtVnd || 25800);
}

function getMetalPricePerUnit(symbol, unit) {
  const m = state.live?.metals?.[symbol] || state.db.priceCache?.metals?.[symbol];
  if (!m) return null;
  const basis = state.db.settings?.goldPriceBasis === 'sell' ? 'sellPerChi' : 'buyPerChi';
  const perChi = Number(m[basis] || m.buyPerChi || 0);
  if (!perChi) return null;
  return unit === 'luong' ? perChi * 10 : perChi;
}

function getCoinPriceUsdt(symbol) {
  const sym = String(symbol || '').toUpperCase();
  if (sym === 'USDT') return { priceUsdt: 1, change24h: 0 };
  const c = state.live?.coins?.[sym] || state.db.priceCache?.coins?.[sym];
  if (!c) return null;
  return { priceUsdt: Number(c.priceUsdt || 0), change24h: Number(c.change24h || 0) };
}

// Init selectors
function initSelectors() {
  const now = new Date();
  const curMonth = now.getMonth() + 1;
  const curYear = now.getFullYear();

  const years = new Set([curYear - 2, curYear - 1, curYear, curYear + 1]);
  state.db.transactions.forEach((t) => {
    const y = Number(String(t.date || '').slice(0, 4));
    if (y > 2000) years.add(y);
  });
  const sortedYears = Array.from(years).sort((a, b) => b - a);

  const monthOpts = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">Tháng ${i + 1}</option>`).join('');
  $('dashMonth').innerHTML = monthOpts;
  $('dashMonth').value = String(curMonth);

  $('filterMonth').innerHTML = `<option value="all">Cả năm</option>` + monthOpts;
  $('filterMonth').value = String(curMonth);

  const yearOpts = sortedYears.map((y) => `<option value="${y}">${y}</option>`).join('');
  $('dashYear').innerHTML = yearOpts;
  $('dashYear').value = String(curYear);
  $('filterYear').innerHTML = `<option value="all">Tất cả năm</option>` + yearOpts;
  $('filterYear').value = String(curYear);

  $('txDate').value = now.toISOString().slice(0, 10);
  updateTxCategories();
  updateAssetFormFields();
}

function updateTxCategories() {
  const type = $('txType').value;
  const list = CATEGORIES[type] || CATEGORIES.expense;
  $('txCategory').innerHTML = list.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
}

function updateAssetFormFields() {
  const kind = $('assetKind').value;
  if (kind === 'coin') {
    $('assetSymbolInput').style.display = 'block';
    $('assetSymbolInput').required = true;
    $('assetMetalSelect').style.display = 'none';
    $('assetUnit').innerHTML = '<option value="coin">Coin</option>';
    $('assetAvgLabel').textContent = 'Giá mua vào (USDT)';
    $('assetAvgBuy').placeholder = 'VD: 55000';
  } else {
    $('assetSymbolInput').style.display = 'none';
    $('assetSymbolInput').required = false;
    $('assetMetalSelect').style.display = 'block';
    const opts = METAL_OPTIONS[kind] || [];
    $('assetMetalSelect').innerHTML = opts.map((o) => `<option value="${o.symbol}">${escapeHtml(o.name)}</option>`).join('');
    $('assetUnit').innerHTML = '<option value="chi">Chỉ</option><option value="luong">Lượng (10 chỉ)</option>';
    $('assetAvgLabel').textContent = 'Giá mua vào (VND / ĐV)';
    $('assetAvgBuy').placeholder = kind === 'gold' ? 'VD: 11800000' : 'VD: 1544000';
  }
}

// Render Dashboard
function renderDashboard() {
  const month = Number($('dashMonth').value);
  const year = Number($('dashYear').value);
  const txs = state.db.transactions || [];

  const monthTxs = txs.filter((t) => {
    const [y, m] = String(t.date || '').split('-').map(Number);
    return y === year && m === month;
  });

  let mIncome = 0, mExpense = 0, mIncomeCnt = 0;
  const catMap = {};
  monthTxs.forEach((t) => {
    const amt = Number(t.amount) || 0;
    if (t.type === 'income') {
      mIncome += amt;
      mIncomeCnt++;
    } else {
      mExpense += amt;
      const cat = t.category || 'Khác';
      catMap[cat] = (catMap[cat] || 0) + amt;
    }
  });

  const mNet = mIncome - mExpense;
  const savingRate = mIncome > 0 ? (mNet / mIncome) * 100 : 0;

  $('kpiMonthIncome').textContent = fmtVnd(mIncome);
  $('kpiMonthIncomeCount').textContent = `${mIncomeCnt} khoản thu`;
  $('kpiMonthExpense').textContent = fmtVnd(mExpense);

  const budget = Number(state.db.settings?.monthlyBudgetVnd || 0);
  if (budget > 0) {
    const usedPct = (mExpense / budget) * 100;
    $('kpiMonthBudgetSub').innerHTML = usedPct > 100
      ? `<span class="text-red">Vượt ngân sách (${usedPct.toFixed(0)}% / ${fmtVnd(budget)})</span>`
      : `Đã dùng ${usedPct.toFixed(0)}% ngân sách (${fmtVnd(budget)})`;
  } else {
    $('kpiMonthBudgetSub').textContent = 'Chưa đặt ngân sách tháng';
  }

  $('kpiMonthNet').textContent = (mNet >= 0 ? '+' : '') + fmtVnd(mNet);
  $('kpiMonthNet').className = 'kpi-value ' + (mNet >= 0 ? 'text-green' : 'text-red');
  $('kpiSurplusBadge').textContent = mNet >= 0 ? 'DƯ' : 'ÂM';
  $('kpiSurplusBadge').className = 'badge ' + (mNet >= 0 ? 'badge-green' : 'badge-red');
  $('kpiSavingRate').textContent = mIncome > 0
    ? `Tỷ lệ giữ lại: ${savingRate.toFixed(1)}%`
    : 'Chưa có thu nhập trong tháng';

  // Wealth KPI
  const { totalCoinUsdt, totalMetalVnd } = computePortfolioTotals();
  const rate = getEffectiveUsdtVnd();
  const totalWealthVnd = totalMetalVnd + totalCoinUsdt * rate;
  $('kpiTotalWealthVnd').textContent = fmtVnd(totalWealthVnd);
  $('kpiWealthBreakdown').textContent = `Coin: ${fmtUsdt(totalCoinUsdt)} • Vàng/Bạc: ${fmtVnd(totalMetalVnd)}`;

  // 12-month chart & table
  $('yearChartTitle').textContent = `Dòng tiền 12 tháng năm ${year}`;
  const monthly = Array.from({ length: 12 }, () => ({ income: 0, expense: 0 }));
  txs.forEach((t) => {
    const [y, m] = String(t.date || '').split('-').map(Number);
    if (y === year && m >= 1 && m <= 12) {
      if (t.type === 'income') monthly[m - 1].income += Number(t.amount) || 0;
      else monthly[m - 1].expense += Number(t.amount) || 0;
    }
  });

  const maxVal = Math.max(1, ...monthly.flatMap((x) => [x.income, x.expense]));
  let yIncome = 0, yExpense = 0;
  $('yearChartBars').innerHTML = monthly.map((m, idx) => {
    yIncome += m.income;
    yExpense += m.expense;
    const hInc = Math.round((m.income / maxVal) * 145);
    const hExp = Math.round((m.expense / maxVal) * 145);
    return `
      <div class="bar-col" title="T${idx + 1}: Thu ${fmtVnd(m.income)} | Chi ${fmtVnd(m.expense)}">
        <div class="bar-pair">
          <div class="bar bar-income" style="height:${hInc}px"></div>
          <div class="bar bar-expense" style="height:${hExp}px"></div>
        </div>
        <div class="bar-label">T${idx + 1}</div>
      </div>`;
  }).join('');

  const yNet = yIncome - yExpense;
  $('yearTotalIncome').textContent = fmtVnd(yIncome);
  $('yearTotalExpense').textContent = fmtVnd(yExpense);
  $('yearTotalNet').textContent = (yNet >= 0 ? '+' : '') + fmtVnd(yNet);
  $('yearTotalNet').className = yNet >= 0 ? 'text-green' : 'text-red';

  $('yearMonthlyTable').innerHTML = monthly.map((m, idx) => {
    const net = m.income - m.expense;
    const ratePct = m.income > 0 ? ((net / m.income) * 100).toFixed(1) + '%' : '--';
    const cls = net > 0 ? 'text-green' : net < 0 ? 'text-red' : 'text-muted';
    return `
      <tr>
        <td><strong>Tháng ${idx + 1}</strong></td>
        <td class="num text-green">${fmtVnd(m.income)}</td>
        <td class="num text-red">${fmtVnd(m.expense)}</td>
        <td class="num ${cls}"><strong>${net > 0 ? '+' : ''}${fmtVnd(net)}</strong></td>
        <td class="num">${ratePct}</td>
      </tr>`;
  }).join('');

  // Category breakdown
  const sortedCats = Object.entries(catMap).sort((a, b) => b[1] - a[1]);
  if (sortedCats.length === 0) {
    $('categoryBreakdown').innerHTML = '<div class="text-muted" style="font-size:0.86rem;">Chưa có khoản chi nào trong tháng này.</div>';
  } else {
    $('categoryBreakdown').innerHTML = sortedCats.map(([cat, amt]) => {
      const pct = mExpense > 0 ? (amt / mExpense) * 100 : 0;
      return `
        <div>
          <div style="display:flex;justify-content:space-between;font-size:0.84rem;margin-bottom:4px;">
            <span>${escapeHtml(cat)}</span>
            <span><strong>${fmtVnd(amt)}</strong> <span class="text-muted">(${pct.toFixed(1)}%)</span></span>
          </div>
          <div style="height:7px;background:var(--bg);border-radius:99px;overflow:hidden;">
            <div style="height:100%;width:${pct.toFixed(1)}%;background:var(--accent);border-radius:99px;"></div>
          </div>
        </div>`;
    }).join('');
  }
}

// Render Cashflow Table
function renderTransactions() {
  const fMonth = $('filterMonth').value;
  const fYear = $('filterYear').value;
  const fType = $('filterType').value;
  const q = $('filterSearch').value.trim().toLowerCase();

  const filtered = (state.db.transactions || [])
    .filter((t) => {
      const [y, m] = String(t.date || '').split('-').map(Number);
      if (fYear !== 'all' && y !== Number(fYear)) return false;
      if (fMonth !== 'all' && m !== Number(fMonth)) return false;
      if (fType !== 'all' && t.type !== fType) return false;
      if (q && !(`${t.note} ${t.category}`.toLowerCase().includes(q))) return false;
      return true;
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  if (filtered.length === 0) {
    $('txTableBody').innerHTML = '<tr><td colspan="6" class="text-muted" style="text-align:center;padding:24px;">Chưa có giao dịch phù hợp.</td></tr>';
    return;
  }

  $('txTableBody').innerHTML = filtered.map((t) => `
    <tr>
      <td>${escapeHtml(t.date)}</td>
      <td><span class="badge ${t.type === 'income' ? 'badge-green' : 'badge-red'}">${t.type === 'income' ? 'THU' : 'CHI'}</span></td>
      <td>${escapeHtml(t.category)}</td>
      <td class="text-muted">${escapeHtml(t.note || '--')}</td>
      <td class="num ${t.type === 'income' ? 'text-green' : 'text-red'}"><strong>${t.type === 'income' ? '+' : '-'}${fmtVnd(t.amount)}</strong></td>
      <td class="num">
        <button class="btn btn-sm" onclick="openEditTx('${t.id}')">Sửa</button>
        <button class="btn btn-sm btn-danger" onclick="deleteTx('${t.id}')">Xóa</button>
      </td>
    </tr>
  `).join('');
}

function computePortfolioTotals() {
  let totalCoinUsdt = 0, totalCoinCost = 0;
  let totalMetalVnd = 0, totalMetalCost = 0;

  (state.db.assets || []).forEach((a) => {
    const qty = Number(a.quantity) || 0;
    const avg = Number(a.avgBuyPrice) || 0;
    if (a.kind === 'coin') {
      const live = getCoinPriceUsdt(a.symbol);
      const curPrice = live ? live.priceUsdt : avg;
      totalCoinUsdt += qty * curPrice;
      totalCoinCost += qty * avg;
    } else {
      const liveUnit = getMetalPricePerUnit(a.symbol, a.unit);
      const curPrice = liveUnit !== null ? liveUnit : avg;
      totalMetalVnd += qty * curPrice;
      totalMetalCost += qty * avg;
    }
  });

  return { totalCoinUsdt, totalCoinCost, totalMetalVnd, totalMetalCost };
}

// Render Assets & Live Tickers
function renderAssets() {
  const nt9999 = state.live?.metals?.GOLD_NT_9999 || state.db.priceCache?.metals?.GOLD_NT_9999;
  const pqSilver = state.live?.metals?.SILVER_PQ_999 || state.db.priceCache?.metals?.SILVER_PQ_999;
  const sjc = state.live?.metals?.GOLD_SJC || state.db.priceCache?.metals?.GOLD_SJC;
  const g9999 = state.live?.metals?.GOLD_9999 || state.db.priceCache?.metals?.GOLD_9999;
  const silver = state.live?.metals?.SILVER_999 || state.db.priceCache?.metals?.SILVER_999;
  const btc = getCoinPriceUsdt('BTC');
  const usdtVnd = getEffectiveUsdtVnd();

  $('tickNtBuy').textContent = nt9999 ? fmtVnd(nt9999.buyPerChi) : '--';
  $('tickNtSell').textContent = nt9999 ? `Bán ra: ${fmtVnd(nt9999.sellPerChi)} / chỉ` : 'Chưa có dữ liệu';

  $('tickPqSilverBuy').textContent = pqSilver ? fmtVnd(pqSilver.buyPerChi * 10) : '--';
  $('tickPqSilverSell').textContent = pqSilver ? `Bán ra: ${fmtVnd(pqSilver.sellPerChi * 10)} / lượng` : 'Chưa có dữ liệu';

  $('tickSjcBuy').textContent = sjc ? fmtVnd(sjc.buyPerChi) : '--';
  $('tick9999Info').textContent = g9999 ? `Nhẫn 9999: ${fmtVnd(g9999.buyPerChi)} / ${fmtVnd(g9999.sellPerChi)}` : 'Chưa có dữ liệu';

  $('tickSilverBuy').textContent = silver ? fmtVnd(silver.buyPerChi * 10) : '--';
  $('tickSilverSell').textContent = silver ? `Bán ra: ${fmtVnd(silver.sellPerChi * 10)} / lượng` : 'Chưa có dữ liệu';

  $('tickBtc').textContent = btc ? fmtUsdt(btc.priceUsdt) : '--';
  $('tickUsdtVnd').textContent = `1 USDT ≈ ${fmtVnd(usdtVnd)} (${btc ? fmtPct(btc.change24h) : '--'})`;

  const coins = (state.db.assets || []).filter((a) => a.kind === 'coin');
  const metals = (state.db.assets || []).filter((a) => a.kind !== 'coin');

  let sumCoinVal = 0, sumCoinCost = 0;
  if (coins.length === 0) {
    $('coinTableBody').innerHTML = '<tr><td colspan="9" class="text-muted" style="text-align:center;padding:20px;">Chưa có Coin nào.</td></tr>';
  } else {
    $('coinTableBody').innerHTML = coins.map((a) => {
      const qty = Number(a.quantity) || 0;
      const avg = Number(a.avgBuyPrice) || 0;
      const live = getCoinPriceUsdt(a.symbol);
      const cur = live ? live.priceUsdt : avg;
      const chg = live ? live.change24h : 0;
      const val = qty * cur;
      const cost = qty * avg;
      const pnl = val - cost;
      const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;
      sumCoinVal += val;
      sumCoinCost += cost;

      return `
        <tr>
          <td><strong>${escapeHtml(a.symbol)}</strong><div class="text-muted" style="font-size:0.75rem;">${escapeHtml(a.note || '')}</div></td>
          <td class="num">${qty}</td>
          <td class="num">${fmtUsdt(avg)}</td>
          <td class="num"><strong>${live ? fmtUsdt(cur) : '<span class="text-muted">--</span>'}</strong></td>
          <td class="num ${chg >= 0 ? 'text-green' : 'text-red'}">${live ? fmtPct(chg) : '--'}</td>
          <td class="num text-muted">${fmtUsdt(cost)}</td>
          <td class="num"><strong>${fmtUsdt(val)}</strong></td>
          <td class="num ${pnl >= 0 ? 'text-green' : 'text-red'}"><strong>${pnl >= 0 ? 'Lời +' : 'Lỗ '}${fmtUsdt(pnl)}</strong><div style="font-size:0.75rem;">(${fmtPct(pnlPct)})</div></td>
          <td class="num">
            <button class="btn btn-sm" onclick="openEditAsset('${a.id}')">Sửa</button>
            <button class="btn btn-sm btn-danger" onclick="deleteAsset('${a.id}')">Xóa</button>
          </td>
        </tr>`;
    }).join('');
  }
  const coinPnl = sumCoinVal - sumCoinCost;
  $('coinTotalSummary').innerHTML = `Tổng: ${fmtUsdt(sumCoinVal)} <span class="text-muted">(≈ ${fmtVnd(sumCoinVal * usdtVnd)})</span> • <span class="${coinPnl >= 0 ? 'text-green' : 'text-red'}">${coinPnl >= 0 ? '+' : ''}${fmtUsdt(coinPnl)}</span>`;

  let sumMetalVal = 0, sumMetalCost = 0;
  if (metals.length === 0) {
    $('metalTableBody').innerHTML = '<tr><td colspan="7" class="text-muted" style="text-align:center;padding:20px;">Chưa có Vàng / Bạc nào.</td></tr>';
  } else {
    $('metalTableBody').innerHTML = metals.map((a) => {
      const qty = Number(a.quantity) || 0;
      const avg = Number(a.avgBuyPrice) || 0;
      const liveUnit = getMetalPricePerUnit(a.symbol, a.unit);
      const cur = liveUnit !== null ? liveUnit : avg;
      const val = qty * cur;
      const cost = qty * avg;
      const pnl = val - cost;
      const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;
      sumMetalVal += val;
      sumMetalCost += cost;
      const unitLabel = a.unit === 'luong' ? 'lượng' : 'chỉ';

      return `
        <tr>
          <td><strong>${escapeHtml(a.name || a.symbol)}</strong><div class="text-muted" style="font-size:0.75rem;">${escapeHtml(a.note || '')}</div></td>
          <td class="num">${qty} ${unitLabel}</td>
          <td class="num">${fmtVnd(avg)}</td>
          <td class="num"><strong>${liveUnit !== null ? fmtVnd(cur) : '--'}</strong></td>
          <td class="num"><strong>${fmtVnd(val)}</strong></td>
          <td class="num ${pnl >= 0 ? 'text-green' : 'text-red'}">${pnl >= 0 ? '+' : ''}${fmtVnd(pnl)}<div style="font-size:0.75rem;">(${fmtPct(pnlPct)})</div></td>
          <td class="num">
            <button class="btn btn-sm" onclick="openEditAsset('${a.id}')">Sửa</button>
            <button class="btn btn-sm btn-danger" onclick="deleteAsset('${a.id}')">Xóa</button>
          </td>
        </tr>`;
    }).join('');
  }
  const metalPnl = sumMetalVal - sumMetalCost;
  $('metalTotalSummary').innerHTML = `Tổng: ${fmtVnd(sumMetalVal)} • <span class="${metalPnl >= 0 ? 'text-green' : 'text-red'}">${metalPnl >= 0 ? '+' : ''}${fmtVnd(metalPnl)}</span>`;
}

function renderSettings() {
  const s = state.db.settings || {};
  $('setMonthlyBudget').value = s.monthlyBudgetVnd || 0;
  $('setUsdtOverride').value = s.usdtVndRateOverride || '';
  $('setGoldBasis').value = s.goldPriceBasis || 'buy';
}

function renderAll() {
  renderDashboard();
  renderTransactions();
  renderAssets();
  renderSettings();
}

// Actions
async function refreshPrices() {
  try {
    const syms = new Set(['BTC', 'ETH', 'SOL', 'BNB']);
    (state.db.assets || []).forEach((a) => {
      if (a.kind === 'coin' && a.symbol) syms.add(a.symbol.toUpperCase());
    });
    const data = await api(`/api/prices?symbols=${encodeURIComponent(Array.from(syms).join(','))}`);
    state.live = data;
    const t = new Date(data.fetchedAt).toLocaleTimeString('vi-VN');
    $('liveDot').className = 'status-dot dot-live';
    $('liveStatusText').textContent = `Live • ${t}`;
    renderAll();
  } catch (err) {
    $('liveDot').className = 'status-dot dot-stale';
    $('liveStatusText').textContent = 'Offline / Cache';
  }
}

window.deleteTx = async (id) => {
  if (!confirm('Xóa giao dịch này?')) return;
  await api(`/api/transactions?id=${encodeURIComponent(id)}`, 'DELETE');
  state.db.transactions = state.db.transactions.filter((t) => t.id !== id);
  renderAll();
};

window.deleteAsset = async (id) => {
  if (!confirm('Xóa tài sản này?')) return;
  await api(`/api/assets?id=${encodeURIComponent(id)}`, 'DELETE');
  state.db.assets = state.db.assets.filter((a) => a.id !== id);
  renderAll();
};

window.openEditTx = (id) => {
  const tx = state.db.transactions.find((t) => t.id === id);
  if (!tx) return;
  $('editModalTitle').textContent = 'Sửa giao dịch';
  const cats = (CATEGORIES[tx.type] || CATEGORIES.expense)
    .map((c) => `<option value="${escapeHtml(c)}" ${c === tx.category ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('');
  $('editModalBody').innerHTML = `
    <form id="editTxForm" style="display:flex;flex-direction:column;gap:12px;">
      <div><label>Loại</label>
        <select id="eTxType">
          <option value="expense" ${tx.type === 'expense' ? 'selected' : ''}>Chi tiêu</option>
          <option value="income" ${tx.type === 'income' ? 'selected' : ''}>Thu nhập</option>
        </select>
      </div>
      <div><label>Số tiền (VND)</label><input type="number" id="eTxAmount" value="${tx.amount}" min="1" required /></div>
      <div><label>Danh mục</label><select id="eTxCat">${cats}</select></div>
      <div><label>Ngày</label><input type="date" id="eTxDate" value="${tx.date}" required /></div>
      <div><label>Ghi chú</label><input type="text" id="eTxNote" value="${escapeHtml(tx.note || '')}" /></div>
      <button type="submit" class="btn btn-primary">Lưu thay đổi</button>
    </form>`;
  $('editModal').classList.add('open');

  $('eTxType').onchange = () => {
    const list = CATEGORIES[$('eTxType').value] || CATEGORIES.expense;
    $('eTxCat').innerHTML = list.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  };

  $('editTxForm').onsubmit = async (e) => {
    e.preventDefault();
    const updated = await api(`/api/transactions?id=${encodeURIComponent(id)}`, 'PUT', {
      type: $('eTxType').value,
      amount: Number($('eTxAmount').value),
      category: $('eTxCat').value,
      date: $('eTxDate').value,
      note: $('eTxNote').value.trim()
    });
    const idx = state.db.transactions.findIndex((t) => t.id === id);
    if (idx >= 0) state.db.transactions[idx] = updated;
    $('editModal').classList.remove('open');
    renderAll();
  };
};

window.openEditAsset = (id) => {
  const a = state.db.assets.find((x) => x.id === id);
  if (!a) return;
  $('editModalTitle').textContent = `Sửa tài sản: ${a.name || a.symbol}`;
  $('editModalBody').innerHTML = `
    <form id="editAssetForm" style="display:flex;flex-direction:column;gap:12px;">
      <div><label>Số lượng</label><input type="number" step="any" id="eAssetQty" value="${a.quantity}" required /></div>
      <div><label>Giá mua vào (${a.kind === 'coin' ? 'USDT' : 'VND'})</label><input type="number" step="any" id="eAssetAvg" value="${a.avgBuyPrice}" required /></div>
      <div><label>Ghi chú</label><input type="text" id="eAssetNote" value="${escapeHtml(a.note || '')}" /></div>
      <button type="submit" class="btn btn-primary">Lưu thay đổi</button>
    </form>`;
  $('editModal').classList.add('open');

  $('editAssetForm').onsubmit = async (e) => {
    e.preventDefault();
    const updated = await api(`/api/assets?id=${encodeURIComponent(id)}`, 'PUT', {
      ...a,
      quantity: Number($('eAssetQty').value),
      avgBuyPrice: Number($('eAssetAvg').value),
      note: $('eAssetNote').value.trim()
    });
    const idx = state.db.assets.findIndex((x) => x.id === id);
    if (idx >= 0) state.db.assets[idx] = updated;
    $('editModal').classList.remove('open');
    renderAll();
  };
};

function switchTab(tabName) {
  document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.style.display = p.id === `tab-${tabName}` ? 'block' : 'none';
  });
}

// Event bindings
document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btnQuickTx').onclick = () => { switchTab('cashflow'); $('txAmount').focus(); };
  $('btnQuickAsset').onclick = () => { switchTab('assets'); $('assetQty').focus(); };
  $('btnRefreshPrices').onclick = refreshPrices;
  $('btnCloseModal').onclick = () => $('editModal').classList.remove('open');
  $('editModal').onclick = (e) => { if (e.target === $('editModal')) $('editModal').classList.remove('open'); };

  $('txType').onchange = updateTxCategories;
  $('assetKind').onchange = updateAssetFormFields;

  ['dashMonth', 'dashYear'].forEach((id) => $(id).onchange = renderDashboard);
  ['filterMonth', 'filterYear', 'filterType'].forEach((id) => $(id).onchange = renderTransactions);
  $('filterSearch').oninput = renderTransactions;

  $('txForm').onsubmit = async (e) => {
    e.preventDefault();
    const created = await api('/api/transactions', 'POST', {
      type: $('txType').value,
      amount: Number($('txAmount').value),
      category: $('txCategory').value,
      date: $('txDate').value,
      note: $('txNote').value.trim()
    });
    state.db.transactions.push(created);
    $('txAmount').value = '';
    $('txNote').value = '';
    renderAll();
  };

  $('assetForm').onsubmit = async (e) => {
    e.preventDefault();
    const kind = $('assetKind').value;
    let symbol, name;
    if (kind === 'coin') {
      symbol = $('assetSymbolInput').value.trim().toUpperCase();
      name = symbol;
    } else {
      symbol = $('assetMetalSelect').value;
      name = $('assetMetalSelect').options[$('assetMetalSelect').selectedIndex].text;
    }
    const created = await api('/api/assets', 'POST', {
      kind,
      symbol,
      name,
      quantity: Number($('assetQty').value),
      unit: $('assetUnit').value,
      avgBuyPrice: Number($('assetAvgBuy').value),
      note: $('assetNote').value.trim()
    });
    state.db.assets.push(created);
    $('assetSymbolInput').value = '';
    $('assetQty').value = '';
    $('assetAvgBuy').value = '';
    $('assetNote').value = '';
    renderAll();
    refreshPrices();
  };

  $('settingsForm').onsubmit = async (e) => {
    e.preventDefault();
    const overrideVal = Number($('setUsdtOverride').value);
    const settings = {
      monthlyBudgetVnd: Number($('setMonthlyBudget').value) || 0,
      usdtVndRateOverride: overrideVal > 0 ? overrideVal : null,
      goldPriceBasis: $('setGoldBasis').value
    };
    state.db.settings = await api('/api/settings', 'POST', settings);
    renderAll();
    alert('Đã lưu cấu hình!');
  };

  $('btnExportJson').onclick = () => {
    const blob = new Blob([JSON.stringify(state.db, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `n3on-wealth-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  };

  $('btnExportCsv').onclick = () => {
    const rows = [['Ngay', 'Loai', 'Danh muc', 'So tien (VND)', 'Ghi chu']];
    state.db.transactions.forEach((t) => {
      rows.push([t.date, t.type === 'income' ? 'Thu' : 'Chi', t.category, t.amount, `"${String(t.note || '').replace(/"/g, '""')}"`]);
    });
    const csv = '\uFEFF' + rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `thu-chi-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  $('importJsonFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const parsed = JSON.parse(text);
    await api('/api/import', 'POST', parsed);
    state.db = await api('/api/db');
    initSelectors();
    renderAll();
    alert('Khôi phục dữ liệu thành công!');
  };

  // Auth UI handlers
  const setAuthMode = (mode) => {
    authMode = mode;
    $('authTabLogin').classList.toggle('active', mode === 'login');
    $('authTabRegister').classList.toggle('active', mode === 'register');
    $('authSubmitBtn').textContent = mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản & Vào app';
    $('authError').style.display = 'none';
  };
  $('authTabLogin').onclick = () => setAuthMode('login');
  $('authTabRegister').onclick = () => setAuthMode('register');

  $('authForm').onsubmit = async (e) => {
    e.preventDefault();
    $('authError').style.display = 'none';
    const username = $('authUsername').value.trim();
    const password = $('authPassword').value;
    try {
      const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const res = await api(endpoint, 'POST', { username, password });
      $('authPassword').value = '';
      await enterApp(res.username);
    } catch (err) {
      $('authError').textContent = err.message;
      $('authError').style.display = 'block';
    }
  };

  $('btnLogout').onclick = async () => {
    await api('/api/auth/logout', 'POST');
    showAuthScreen();
  };

  // Check existing session
  try {
    const me = await api('/api/auth/me');
    if (me.authenticated) {
      await enterApp(me.username);
    } else {
      showAuthScreen();
    }
  } catch {
    showAuthScreen();
  }
});
