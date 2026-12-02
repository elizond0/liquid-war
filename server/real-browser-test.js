// 真机浏览器联机测试：两个独立 Chromium 进程，走稳定入口 online-live.html。
// 验证：跳转、自动 wss、创建/加入、双方座位、快照一致、双向光标同步、页面错误、离开房间。
'use strict';
const puppeteer = require('puppeteer-core');

const STABLE = process.env.STABLE || 'https://elizond0.github.io/liquid-war/server/online-live.html';
const SHOT_A = process.env.SHOT_A || '/workspace/liquid-war/shots-v2/real-a.png';
const SHOT_B = process.env.SHOT_B || '/workspace/liquid-war/shots-v2/real-b.png';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
function ok(name, cond, detail) {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail !== undefined ? ' — ' + detail : ''));
}
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return null;
}

async function openPlayer(label) {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    headless: true
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(label + ':' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(label + ':console:' + m.text().slice(0, 120)); });
  page.on('response', r => { if (r.status() >= 400) errors.push(label + ':http' + r.status() + ':' + r.url().slice(0, 140)); });
  const sep = STABLE.includes('?') ? '&' : '?';
  await page.goto(STABLE + sep + 't=' + Date.now(), { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.LWOnline && !!document.getElementById('url') && !!document.getElementById('btn-create'), { timeout: 90000 });
  return { browser, page, errors, label };
}

async function state(p) {
  return p.evaluate(() => {
    const s = window.LWOnline && window.LWOnline.getSnapshot();
    return {
      conn: document.getElementById('conn').textContent,
      seat: document.getElementById('rm-seat').textContent,
      code: document.getElementById('rm-code').textContent,
      tick: Number(document.getElementById('rm-tick').textContent || 0),
      rtt: document.getElementById('rm-rtt').textContent,
      status: document.getElementById('battle-status').textContent,
      lobby: document.getElementById('lobby-status').textContent,
      url: document.getElementById('url').value,
      battleVisible: !document.getElementById('battle').classList.contains('hidden'),
      snap: s ? {
        tick: s.tick,
        teams: s.teams.map(t => ({ x: t.x, y: t.y, active: t.active })),
        counts: s.counts, total: s.total,
        pteamLen: s.pteam.length, pxLen: s.px.length, hpLvLen: s.hpLv.length
      } : null
    };
  });
}

async function move(p, fx, fy) {
  const box = await p.$eval('#cv', el => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await p.mouse.move(box.x + box.w * fx, box.y + box.h * fy);
}

(async () => {
  console.log('真机浏览器联机测试');
  console.log('入口:', STABLE);
  const a = await openPlayer('A');
  const b = await openPlayer('B');

  const sa0 = await state(a.page), sb0 = await state(b.page);
  if (!STABLE.includes('127.0.0.1')) {
    const landed = new URL(a.page.url());
    const passedWs = landed.searchParams.get('ws') || '';
    ok('稳定入口把当前隧道wss传给对战页', landed.pathname.endsWith('/server/online.html') && /^wss:\/\/[^/]+\/lw\/ws$/.test(passedWs), a.page.url());
  } else {
    console.log('  · 本地页面直连公网服务端模式，跳过入口跳转断言');
  }
  const urlOk = STABLE.includes('127.0.0.1')
    ? /^ws:\/\/[^/]+:\d+\/ws$/.test(sa0.url)
    : /^wss:\/\/[^/]+\/lw\/ws$/.test(sa0.url);
  ok('A/B 默认服务端地址正确', urlOk && sa0.url === sb0.url, sa0.url + ' / ' + sb0.url);

  await a.page.click('#btn-create');
  await a.page.waitForFunction(() => !document.getElementById('battle').classList.contains('hidden'), { timeout: 30000 });
  const code = await a.page.$eval('#rm-code', el => el.textContent.trim());
  ok('A 创建房间成功', /^[A-Z2-9]{6}$/.test(code), code);

  await b.page.click('#code');
  await b.page.keyboard.type(code);
  await b.page.click('#btn-join');
  await b.page.waitForFunction(() => !document.getElementById('battle').classList.contains('hidden'), { timeout: 30000 });

  const ready = await waitFor(async () => {
    const x = await state(a.page), y = await state(b.page);
    return (x.snap && y.snap && x.snap.tick > 10 && y.snap.tick > 10) ? { x, y } : null;
  }, 20000);
  ok('双方收到服务端快照', !!ready, ready ? ready.x.snap.tick + '/' + ready.y.snap.tick : 'timeout');
  if (!ready) throw new Error('双方未收到快照');

  ok('A/B 座位正确', /P1/.test(ready.x.seat) && /P2/.test(ready.y.seat), ready.x.seat + ' / ' + ready.y.seat);
  ok('房间码一致', ready.x.code === code && ready.y.code === code, ready.x.code + '/' + ready.y.code);
  ok('状态栏无握手误报', !/handshake required/.test(ready.x.lobby) && !/handshake required/.test(ready.y.lobby));
  ok('粒子快照字段完整', ready.x.snap.pteamLen === ready.x.snap.total && ready.x.snap.pxLen === ready.x.snap.total && ready.x.snap.hpLvLen === ready.x.snap.total,
    ready.x.snap.total + '/' + ready.x.snap.pteamLen);
  ok('双方粒子守恒', ready.x.snap.counts.reduce((s, v) => s + v, 0) <= ready.x.snap.total && ready.y.snap.counts.reduce((s, v) => s + v, 0) <= ready.y.snap.total,
    ready.x.snap.counts.join(',') + ' / ' + ready.y.snap.counts.join(','));

  const baseA0 = ready.x.snap.teams[0].x, baseA1 = ready.x.snap.teams[0].y;
  await move(a.page, 0.82, 0.55);
  await move(b.page, 0.18, 0.45);

  const conv = await waitFor(async () => {
    const x = await state(a.page), y = await state(b.page);
    if (!x.snap || !y.snap) return null;
    const xa0 = x.snap.teams[0].x, xb0 = y.snap.teams[0].x;
    const xa1 = x.snap.teams[1].x, xb1 = y.snap.teams[1].x;
    if (xa0 > baseA0 + 20 && xa1 < 150 && Math.abs(xa0 - xb0) < 8 && Math.abs(xa1 - xb1) < 8) return { x, y };
    return null;
  }, 20000);

  ok('A 鼠标驱动 P1 光标右移', !!conv && conv.x.snap.teams[0].x > baseA0 + 20,
    conv ? baseA0 + ' -> ' + conv.x.snap.teams[0].x : 'timeout');
  ok('B 鼠标驱动 P2 光标左移', !!conv && conv.x.snap.teams[1].x < 150,
    conv ? conv.x.snap.teams[1].x : 'timeout');
  ok('双方看到的光标位置一致（容差）', !!conv,
    conv ? 'P1 ' + conv.x.snap.teams[0].x.toFixed(1) + '/' + conv.y.snap.teams[0].x.toFixed(1) +
      '，P2 ' + conv.x.snap.teams[1].x.toFixed(1) + '/' + conv.y.snap.teams[1].x.toFixed(1) : 'timeout');

  const finalA = await state(a.page), finalB = await state(b.page);
  // 本地 RTT 接近 0 时，光标很快收敛，等待窗口可能只有十几个 tick；公网会明显更多。
  ok('快照持续推进', finalA.snap.tick > ready.x.snap.tick + 10 && finalB.snap.tick > ready.y.snap.tick + 10,
    finalA.snap.tick + '/' + finalB.snap.tick);
  const rttReady = await waitFor(async () => {
    const x = await state(a.page), y = await state(b.page);
    return (/ms/.test(x.rtt) && /ms/.test(y.rtt)) ? { x, y } : null;
  }, 5000);
  ok('RTT 面板已更新', !!rttReady, rttReady ? rttReady.x.rtt + ' / ' + rttReady.y.rtt : 'timeout');

  await a.page.screenshot({ path: SHOT_A });
  await b.page.screenshot({ path: SHOT_B });

  await a.page.click('#btn-leave');
  await b.page.click('#btn-leave');
  await sleep(1000);
  const leftA = await a.page.evaluate(() => !document.getElementById('lobby').classList.contains('hidden'));
  const leftB = await b.page.evaluate(() => !document.getElementById('lobby').classList.contains('hidden'));
  ok('离开房间回到大厅', leftA && leftB, leftA + '/' + leftB);

  const allErrors = a.errors.concat(b.errors);
  ok('浏览器页面错误为0', allErrors.length === 0, allErrors.join('; ') || '0');

  await a.browser.close();
  await b.browser.close();
  const failed = results.filter(r => !r.ok).length;
  console.log('\n小计 ' + (results.length - failed) + '/' + results.length + ' 通过');
  console.log('结果：' + (failed ? '发现 bug' : '未发现联机 bug'));
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error('测试异常:', e.message); if (e.stack) console.error(e.stack); process.exit(2); });
