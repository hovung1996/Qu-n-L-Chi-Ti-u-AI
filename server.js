'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3456);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT_DIR, 'data');
const USERS_DIR = path.join(DATA_DIR, 'users');
const USERS_INDEX_PATH = path.join(DATA_DIR, 'users.json');
const SESSIONS_PATH = path.join(DATA_DIR, 'sessions.json');
const PRICE_CACHE_PATH = path.join(DATA_DIR, 'price_cache.json');

fs.mkdirSync(USERS_DIR, { recursive: true });

function readJsonFile(filePath, defaultObj) {
  try {
    if (!fs.existsSync(filePath)) {
      writeJsonFile(filePath, defaultObj);
      return structuredClone(defaultObj);
    }
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return structuredClone(defaultObj);
    return JSON.parse(raw);
  } catch {
    return structuredClone(defaultObj);
  }
}

function writeJsonFile(filePath, obj) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function defaultUserDb() {
  return {
    transactions: [],
    assets: [],
    settings: {
      usdtVndRateOverride: null,
      monthlyBudgetVnd: 0,
      goldPriceBasis: 'buy'
    }
  };
}

function getUserDbPath(username) {
  return path.join(USERS_DIR, `${username.toLowerCase()}.json`);
}

function readUserDb(username) {
  const obj = readJsonFile(getUserDbPath(username), defaultUserDb());
  return {
    transactions: Array.isArray(obj.transactions) ? obj.transactions : [],
    assets: Array.isArray(obj.assets) ? obj.assets : [],
    settings: obj.settings || defaultUserDb().settings
  };
}

function writeUserDb(username, dbObj) {
  writeJsonFile(getUserDbPath(username), dbObj);
}

function hashPassword(salt, password) {
  return crypto.createHash('sha256').update(`${salt}:${password}`, 'utf8').digest('hex');
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

function readUsersIndex() {
  const obj = readJsonFile(USERS_INDEX_PATH, { users: [] });
  return { users: Array.isArray(obj.users) ? obj.users : [] };
}

function readSessions() {
  const obj = readJsonFile(SESSIONS_PATH, { sessions: {} });
  return obj.sessions && typeof obj.sessions === 'object' ? obj.sessions : {};
}

function writeSessions(sessions) {
  writeJsonFile(SESSIONS_PATH, { sessions });
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      map[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return map;
}

function getAuthenticatedUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies.n3on_session || null;
  if (!token && req.headers.authorization) {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization);
    if (m) token = m[1].trim();
  }
  if (!token) return null;

  const sessions = readSessions();
  const sess = sessions[token];
  if (!sess) return null;
  if (sess.expiresAt && new Date(sess.expiresAt) < new Date()) {
    delete sessions[token];
    writeSessions(sessions);
    return null;
  }
  return { username: sess.username, token };
}

function httpGetText(targetUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const lib = targetUrl.startsWith('https://') ? https : http;
    const req = lib.get(
      targetUrl,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; N3ON-Wealth/1.0)',
          Accept: 'application/json,text/html,*/*'
        }
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return httpGetText(res.headers.location, timeoutMs).then(resolve, reject);
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Timeout'));
    });
    req.on('error', reject);
  });
}

async function httpGetJson(targetUrl, timeoutMs = 8000) {
  const text = await httpGetText(targetUrl, timeoutMs);
  return JSON.parse(text);
}

let liveMemory = { fetchedAt: 0, data: null };

async function fetchLivePrices(coinSymbols) {
  const nowMs = Date.now();
  const cleanSymbols = [...new Set(
    (coinSymbols || [])
      .map((s) => String(s || '').trim().toUpperCase())
      .filter((s) => s && s !== 'USDT')
  )];
  if (cleanSymbols.length === 0) cleanSymbols.push('BTC', 'ETH', 'SOL', 'BNB');

  if (liveMemory.data && nowMs - liveMemory.fetchedAt < 20000) {
    const allPresent = cleanSymbols.every((s) => liveMemory.data.coins[s]);
    if (allPresent) return liveMemory.data;
  }

  const result = {
    fetchedAt: new Date(nowMs).toISOString(),
    usdtVnd: null,
    coins: { USDT: { priceUsdt: 1.0, change24h: 0.0 } },
    metals: {},
    sources: {
      coin: 'ok',
      fx: 'ok',
      gold: 'ok',
      silver: 'ok',
      ngocThinh: 'ok',
      phuQuy: 'ok'
    }
  };

  await Promise.all([
    // 1. Coin prices (Binance)
    (async () => {
      try {
        const pairs = JSON.stringify(cleanSymbols.map((s) => `${s}USDT`));
        const tickers = await httpGetJson(
          `https://api.binance.com/api/v3/ticker/24hr?symbols=${encodeURIComponent(pairs)}`,
          6000
        );
        for (const t of tickers) {
          const sym = t.symbol.replace(/USDT$/, '');
          result.coins[sym] = {
            priceUsdt: Number(t.lastPrice),
            change24h: Number(t.priceChangePercent)
          };
        }
      } catch {
        let anyOk = false;
        await Promise.all(
          cleanSymbols.map(async (sym) => {
            try {
              const t = await httpGetJson(`https://api.binance.com/api/v3/ticker/24hr?symbol=${sym}USDT`, 4000);
              result.coins[sym] = {
                priceUsdt: Number(t.lastPrice),
                change24h: Number(t.priceChangePercent)
              };
              anyOk = true;
            } catch {}
          })
        );
        if (!anyOk) result.sources.coin = 'error';
      }
    })(),

    // 2. USDT -> VND (CoinGecko)
    (async () => {
      try {
        const cg = await httpGetJson('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=vnd', 6000);
        if (cg?.tether?.vnd) result.usdtVnd = Number(cg.tether.vnd);
        else result.sources.fx = 'error';
      } catch {
        result.sources.fx = 'error';
      }
    })(),

    // 3. PNJ Gold
    (async () => {
      try {
        const pnj = await httpGetJson('https://edge-api.pnj.io/ecom-frontend/v1/get-gold-price?zone=00', 6000);
        for (const item of pnj.data || []) {
          if (item.masp === 'SJC') {
            result.metals.GOLD_SJC = {
              name: 'Vàng miếng SJC 999.9',
              buyPerChi: Number(item.giamua) * 1000,
              sellPerChi: Number(item.giaban) * 1000,
              source: 'PNJ'
            };
          } else if (item.masp === 'N24K') {
            result.metals.GOLD_9999 = {
              name: 'Vàng nhẫn 999.9 (PNJ)',
              buyPerChi: Number(item.giamua) * 1000,
              sellPerChi: Number(item.giaban) * 1000,
              source: 'PNJ'
            };
          }
        }
        if (!result.metals.GOLD_SJC && !result.metals.GOLD_9999) result.sources.gold = 'error';
      } catch {
        result.sources.gold = 'error';
      }
    })(),

    // 4. Ancarat Silver
    (async () => {
      try {
        const html = await httpGetText('https://giabac.ancarat.com/', 7000);
        const m = /1\s*lượng<\/a><\/td><td[^>]*>([\d,]+)<\/td><td[^>]*>([\d,]+)<\/td>/i.exec(html);
        if (m) {
          const sellLuong = Number(m[1].replace(/,/g, ''));
          const buyLuong = Number(m[2].replace(/,/g, ''));
          result.metals.SILVER_999 = {
            name: 'Bạc miếng 999 (Ancarat)',
            buyPerChi: Math.round(buyLuong / 10),
            sellPerChi: Math.round(sellLuong / 10),
            source: 'Ancarat'
          };
        } else {
          result.sources.silver = 'error';
        }
      } catch {
        result.sources.silver = 'error';
      }
    })(),

    // 5. Ngoc Thinh Da Nang
    (async () => {
      try {
        const html = await httpGetText('https://ngocthinh-jewelry.vn/pages/bang-gia-vang', 8000);
        const re = /<div[^>]*class="stylecus headerindex1"[^>]*>([\s\S]*?)<\/div>\s*<div[^>]*class="stylecus headerindex2"[^>]*>([\s\S]*?)<\/div>\s*<div[^>]*class="stylecus headerindex3"[^>]*>([\s\S]*?)<\/div>/gi;
        let m;
        while ((m = re.exec(html)) !== null) {
          const label = m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
          const buyVal = Number(m[2].replace(/<[^>]+>/g, '').replace(/[^\d]/g, ''));
          const sellVal = Number(m[3].replace(/<[^>]+>/g, '').replace(/[^\d]/g, ''));
          if (!buyVal || !sellVal) continue;
          if (/9999/.test(label) && !result.metals.GOLD_NT_9999) {
            result.metals.GOLD_NT_9999 = {
              name: 'Vàng 9999 nhẫn tròn (Ngọc Thịnh ĐN)',
              buyPerChi: buyVal,
              sellPerChi: sellVal,
              source: 'Ngọc Thịnh ĐN'
            };
          } else if (/Vàng 98\s*\(nhẫn/i.test(label) && !result.metals.GOLD_NT_98) {
            result.metals.GOLD_NT_98 = {
              name: 'Vàng 98 nhẫn tròn (Ngọc Thịnh ĐN)',
              buyPerChi: buyVal,
              sellPerChi: sellVal,
              source: 'Ngọc Thịnh ĐN'
            };
          }
        }
        if (!result.metals.GOLD_NT_9999) result.sources.ngocThinh = 'error';
      } catch {
        result.sources.ngocThinh = 'error';
      }
    })(),

    // 6. Phu Quy Group
    (async () => {
      try {
        const html = await httpGetText('https://phuquygroup.vn/', 8000);
        const mSilver = /Bạc thỏi Phú Quý 999[\s\S]*?buy-price">([\d,]+)<\/td>\s*<td[^>]*sell-price">([\d,]+)<\/td>/i.exec(html);
        if (mSilver) {
          result.metals.SILVER_PQ_999 = {
            name: 'Bạc thỏi Phú Quý 999',
            buyPerChi: Number(mSilver[1].replace(/,/g, '')),
            sellPerChi: Number(mSilver[2].replace(/,/g, '')),
            source: 'Phú Quý'
          };
        } else {
          result.sources.phuQuy = 'error';
        }
        const mGold = /Nhẫn tròn Phú Quý 999\.9[\s\S]*?buy-price">([\d,]+)<\/td>\s*<td[^>]*sell-price">([\d,]+)<\/td>/i.exec(html);
        if (mGold) {
          result.metals.GOLD_PQ_9999 = {
            name: 'Nhẫn tròn Phú Quý 999.9',
            buyPerChi: Number(mGold[1].replace(/,/g, '')),
            sellPerChi: Number(mGold[2].replace(/,/g, '')),
            source: 'Phú Quý'
          };
        }
      } catch {
        result.sources.phuQuy = 'error';
      }
    })()
  ]);

  const cache = readJsonFile(PRICE_CACHE_PATH, { updatedAt: null, usdtVnd: 25800, coins: {}, metals: {} });
  if (!result.usdtVnd && cache.usdtVnd) {
    result.usdtVnd = Number(cache.usdtVnd);
    result.sources.fx = 'cached';
  }
  result.coins = { ...(cache.coins || {}), ...result.coins };
  result.metals = { ...(cache.metals || {}), ...result.metals };

  writeJsonFile(PRICE_CACHE_PATH, {
    updatedAt: result.fetchedAt,
    usdtVnd: result.usdtVnd || cache.usdtVnd || 25800,
    coins: result.coins,
    metals: result.metals
  });

  liveMemory = { fetchedAt: nowMs, data: result };
  return result;
}

function readBodyJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > 5 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = u.pathname;
    const method = req.method.toUpperCase();
    const isHttps = req.headers['x-forwarded-proto'] === 'https';
    const secureFlag = isHttps ? '; Secure' : '';

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, time: new Date().toISOString() });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const auth = getAuthenticatedUser(req);
      return sendJson(res, 200, auth ? { authenticated: true, username: auth.username } : { authenticated: false });
    }

    if (pathname === '/api/auth/register' && method === 'POST') {
      const body = await readBodyJson(req);
      const uname = String(body?.username || '').trim().toLowerCase();
      const pwd = String(body?.password || '');

      if (!/^[a-z0-9_.-]{3,24}$/.test(uname)) {
        return sendJson(res, 400, { error: 'Tên đăng nhập 3-24 ký tự (chữ thường, số, _, ., -)' });
      }
      if (pwd.length < 4) {
        return sendJson(res, 400, { error: 'Mật khẩu phải từ 4 ký tự trở lên' });
      }

      const idx = readUsersIndex();
      if (idx.users.some((x) => x.username === uname)) {
        return sendJson(res, 409, { error: 'Tên đăng nhập đã tồn tại' });
      }

      const salt = randomToken(12);
      const hash = hashPassword(salt, pwd);
      idx.users.push({ username: uname, salt, hash, createdAt: new Date().toISOString() });
      writeJsonFile(USERS_INDEX_PATH, idx);
      readUserDb(uname);

      const token = randomToken(24);
      const sessions = readSessions();
      sessions[token] = { username: uname, expiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString() };
      writeSessions(sessions);

      return sendJson(res, 201, { ok: true, username: uname, token }, {
        'Set-Cookie': `n3on_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureFlag}`
      });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readBodyJson(req);
      const uname = String(body?.username || '').trim().toLowerCase();
      const pwd = String(body?.password || '');

      const idx = readUsersIndex();
      const user = idx.users.find((x) => x.username === uname);
      if (!user || hashPassword(user.salt, pwd) !== user.hash) {
        return sendJson(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu' });
      }

      const token = randomToken(24);
      const sessions = readSessions();
      sessions[token] = { username: uname, expiresAt: new Date(Date.now() + 30 * 86400 * 1000).toISOString() };
      writeSessions(sessions);

      return sendJson(res, 200, { ok: true, username: uname, token }, {
        'Set-Cookie': `n3on_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureFlag}`
      });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const auth = getAuthenticatedUser(req);
      if (auth) {
        const sessions = readSessions();
        delete sessions[auth.token];
        writeSessions(sessions);
      }
      return sendJson(res, 200, { ok: true }, {
        'Set-Cookie': `n3on_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`
      });
    }

    if (pathname === '/api/prices' && method === 'GET') {
      const qs = u.searchParams.get('symbols');
      const syms = qs ? qs.split(',') : [];
      const auth = getAuthenticatedUser(req);
      if (auth) {
        const udb = readUserDb(auth.username);
        for (const a of udb.assets) {
          if (a.kind === 'coin' && a.symbol) syms.push(a.symbol);
        }
      }
      const prices = await fetchLivePrices(syms);
      return sendJson(res, 200, prices);
    }

    if (pathname.startsWith('/api/')) {
      const auth = getAuthenticatedUser(req);
      if (!auth) return sendJson(res, 401, { error: 'Vui lòng đăng nhập' });
      const uname = auth.username;

      if (pathname === '/api/db' && method === 'GET') {
        const udb = readUserDb(uname);
        udb.priceCache = readJsonFile(PRICE_CACHE_PATH, { updatedAt: null, usdtVnd: 25800, coins: {}, metals: {} });
        return sendJson(res, 200, udb);
      }

      if (pathname === '/api/transactions' && method === 'POST') {
        const body = await readBodyJson(req);
        const udb = readUserDb(uname);
        const tx = {
          id: randomToken(6),
          type: String(body.type),
          amount: Number(body.amount),
          category: String(body.category),
          date: String(body.date),
          note: String(body.note || ''),
          createdAt: new Date().toISOString()
        };
        udb.transactions.push(tx);
        writeUserDb(uname, udb);
        return sendJson(res, 201, tx);
      }

      if (pathname === '/api/transactions' && method === 'PUT') {
        const id = u.searchParams.get('id');
        const body = await readBodyJson(req);
        const udb = readUserDb(uname);
        const tx = udb.transactions.find((t) => t.id === id);
        if (!tx) return sendJson(res, 404, { error: 'Not found' });
        tx.type = String(body.type);
        tx.amount = Number(body.amount);
        tx.category = String(body.category);
        tx.date = String(body.date);
        tx.note = String(body.note || '');
        writeUserDb(uname, udb);
        return sendJson(res, 200, tx);
      }

      if (pathname === '/api/transactions' && method === 'DELETE') {
        const id = u.searchParams.get('id');
        const udb = readUserDb(uname);
        udb.transactions = udb.transactions.filter((t) => t.id !== id);
        writeUserDb(uname, udb);
        return sendJson(res, 200, { deleted: id });
      }

      if (pathname === '/api/assets' && method === 'POST') {
        const body = await readBodyJson(req);
        const udb = readUserDb(uname);
        const asset = {
          id: randomToken(6),
          kind: String(body.kind),
          symbol: String(body.symbol),
          name: String(body.name || body.symbol),
          quantity: Number(body.quantity),
          unit: String(body.unit),
          avgBuyPrice: Number(body.avgBuyPrice),
          note: String(body.note || ''),
          createdAt: new Date().toISOString()
        };
        udb.assets.push(asset);
        writeUserDb(uname, udb);
        return sendJson(res, 201, asset);
      }

      if (pathname === '/api/assets' && method === 'PUT') {
        const id = u.searchParams.get('id');
        const body = await readBodyJson(req);
        const udb = readUserDb(uname);
        const a = udb.assets.find((x) => x.id === id);
        if (!a) return sendJson(res, 404, { error: 'Not found' });
        a.kind = String(body.kind);
        a.symbol = String(body.symbol);
        a.name = String(body.name || body.symbol);
        a.quantity = Number(body.quantity);
        a.unit = String(body.unit);
        a.avgBuyPrice = Number(body.avgBuyPrice);
        a.note = String(body.note || '');
        writeUserDb(uname, udb);
        return sendJson(res, 200, a);
      }

      if (pathname === '/api/assets' && method === 'DELETE') {
        const id = u.searchParams.get('id');
        const udb = readUserDb(uname);
        udb.assets = udb.assets.filter((x) => x.id !== id);
        writeUserDb(uname, udb);
        return sendJson(res, 200, { deleted: id });
      }

      if (pathname === '/api/settings' && method === 'POST') {
        const body = await readBodyJson(req);
        const udb = readUserDb(uname);
        udb.settings = body;
        writeUserDb(uname, udb);
        return sendJson(res, 200, udb.settings);
      }

      if (pathname === '/api/import' && method === 'POST') {
        const body = await readBodyJson(req);
        const udb = readUserDb(uname);
        if (Array.isArray(body.transactions)) udb.transactions = body.transactions;
        if (Array.isArray(body.assets)) udb.assets = body.assets;
        if (body.settings) udb.settings = body.settings;
        writeUserDb(uname, udb);
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: 'Not found' });
    }

    // Static files
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const fullPath = path.resolve(PUBLIC_DIR, rel);
    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end();
    }
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      return fs.createReadStream(fullPath).pipe(res);
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    sendJson(res, 500, { error: err.message || 'Internal Server Error' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[N3ON Wealth Cloud] Listening on http://0.0.0.0:${PORT} (DATA_DIR=${DATA_DIR})`);
});
