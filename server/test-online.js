// 联机服务端端到端测试（第一阶段）
// 验证：房间创建/加入、双人输入同步、服务端权威推进、粒子守恒、快照字段、重连令牌、ping/pong。
'use strict';
const WebSocket = require('ws');
const assert = require('assert');

const WS_URL = process.env.WS_URL || 'ws://127.0.0.1:8788/ws';
// 公网 Quick Tunnel 偶发秒级抖动（实测 RTT  spikes 可达 1.5s+），
// 单条 ping/pong 给 20s 预算，避免把网络抖动误判成服务端故障。
const TIMEOUT = 20000;

let passed = 0, failed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✓', name); }
  else { failed++; console.log('  ✗', name, detail !== undefined ? '— ' + detail : ''); }
}
function wait(ms) { return new Promise(r => setTimeout(r, ms)); }
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await wait(100);
  }
  return null;
}

function decodeU8(s) {
  const buf = Buffer.from(s, 'base64');
  const out = new Uint8Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i];
  return out;
}
function decoded(snap) {
  if (!snap) return null;
  if (snap.enc !== 'u8b64') return snap;
  return {
    ...snap,
    pteam: Array.from(decodeU8(snap.pteam), v => v === 255 ? -1 : v),
    px: decodeU8(snap.px), py: decodeU8(snap.py), hpLv: decodeU8(snap.hpLv)
  };
}

function client() {
  const ws = new WebSocket(WS_URL);
  const queue = [];
  ws.on('message', raw => {
    const msg = JSON.parse(raw);
    const i = queue.findIndex(q => q.match(msg));
    if (i >= 0) { clearTimeout(queue[i].timer); queue[i].resolve(msg); queue.splice(i, 1); }
    if (msg.t === 'snap') lastSnap.set(ws, msg);
  });
  const lastSnap = new Map();
  return {
    ws,
    ready: () => new Promise((res, rej) => {
      if (ws.readyState === WebSocket.OPEN) return res();
      ws.once('open', res); ws.once('error', rej);
    }),
    send: obj => ws.send(JSON.stringify(obj)),
    expect: (match, ms) => new Promise((resolve, reject) => {
      const hit = queue.find(q => q.match === match);
      if (hit) return resolve(hit.promise);
      const rec = { match, resolve };
      rec.promise = new Promise((res, rej) => { rec.resolveReal = res; });
      // 简化：直接返回一次匹配
      const timer = setTimeout(() => reject(new Error('timeout waiting message')), ms || TIMEOUT);
      const onMsg = raw => {
        const msg = JSON.parse(raw);
        if (match(msg)) { ws.off('message', onMsg); clearTimeout(timer); resolve(msg); }
      };
      ws.on('message', onMsg);
    }),
    snap: () => decoded(lastSnap.get(ws)),
    close: () => ws.close()
  };
}

(async () => {
  console.log('联机服务端端到端测试');
  console.log('目标:', WS_URL);

  const a = client(); await a.ready();
  a.send({ t: 'health' });
  const health = await a.expect(m => m.t === 'health');
  ok('服务端健康检查', health.ok === true, JSON.stringify(health));

  a.send({ t: 'create', opts: { teams: 2, map: 'open', seed: 424242 } });
  const ja = await a.expect(m => m.t === 'joined');
  ok('创建房间返回房间码', /^[A-Z2-9]{6}$/.test(ja.code), ja.code);
  ok('创建者落座 seat 0', ja.seat === 0, ja.seat);
  ok('种子透传', ja.seed === 424242, ja.seed);
  const code = ja.code;

  const b = client(); await b.ready();
  b.send({ t: 'join', code: code.toLowerCase() });
  const jb = await b.expect(m => m.t === 'joined');
  ok('小写房间码可加入', jb.code === code, jb.code);
  ok('加入者落座 seat 1', jb.seat === 1, jb.seat);
  ok('两人种子一致', jb.seed === ja.seed, jb.seed);

  // 第三人加入应被拒
  const c = client(); await c.ready();
  c.send({ t: 'join', code });
  const err = await c.expect(m => m.t === 'err');
  ok('满员房间拒绝第三人', /full/.test(err.m), err.m);
  c.close();

  // 等快照
  await wait(500);
  const sa = a.snap(), sb = b.snap();
  ok('双方都收到快照', !!sa && !!sb, 'sa=' + !!sa + ' sb=' + !!sb);
  if (sa && sb) {
    ok('快照包含粒子归属数组', Array.isArray(sa.pteam) && sa.pteam.length === sa.total, sa.pteam && sa.pteam.length + '/' + sa.total);
    // 公网 wss 两端各自经历独立队列/转发；tick 是 60Hz 服务端帧号，
    // 1 秒 RTT 就可能造成约 60 tick 偏差。服务端权威一致性由光标收敛断言保证。
    ok('快照 tick 在公网延迟容差内一致', Math.abs(sa.tick - sb.tick) <= 180, sa.tick + '/' + sb.tick);
    ok('快照队伍数为2', sa.teams.length === 2, sa.teams.length);
    // 粒子守恒：存活粒子数 === total
    let alive = 0;
    for (let i = 0; i < sa.pteam.length; i++) if (sa.pteam[i] >= 0) alive++;
    ok('粒子守恒（存活数=总数）', alive === sa.total, alive + '/' + sa.total);
  }

  // 服务端权威：A 发送输入，B 的快照里 A 光标应移动
  const before = a.snap().teams[0].x;
  const gw = a.snap().gw;
  a.send({ t: 'input', x: gw - 5, y: 20 });
  const moved = await waitFor(() => {
    const saNow = a.snap(), sbNow = b.snap();
    if (!saNow || !sbNow) return null;
    const xa = saNow.teams[0].x, xb = sbNow.teams[0].x;
    return (xa > before + 1 && xb > before + 1) ? { xa, xb } : null;
  }, 10000);
  ok('输入驱动服务端光标移动', !!moved && moved.xa > before + 1,
    before + ' -> ' + (moved ? moved.xa : 'timeout'));
  // 两端各自收 10Hz 快照，公网 RTT 高时最新快照可能相差数 tick；
  // 等待光标停稳后再比较，而不是拿第一次“都动了”的瞬时值比较。
  const converged = await waitFor(() => {
    const saNow = a.snap(), sbNow = b.snap();
    if (!saNow || !sbNow) return null;
    const xa = saNow.teams[0].x, xb = sbNow.teams[0].x;
    return Math.abs(xa - xb) < 2 ? { xa, xb } : null;
  }, 12000);
  ok('双方看到同一光标位置（等待收敛）', !!converged,
    converged ? converged.xa + '/' + converged.xb : 'timeout');

  // 反作弊：客户端伪造粒子血量与归属字段，不得影响服务端
  a.send({ t: 'input', x: 10, y: 10, pteam: new Array(100).fill(0), php: new Array(100).fill(99) });
  await wait(300);
  const cheatSnap = a.snap();
  ok('伪造粒子字段被忽略', cheatSnap.pteam.length === cheatSnap.total && cheatSnap.total > 100,
    cheatSnap.pteam.length + '/' + cheatSnap.total);

  // ping/pong 延迟测量
  const t0 = Date.now();
  a.send({ t: 'ping', c: 123 });
  const pong = await a.expect(m => m.t === 'pong' && m.c === 123);
  const rtt = Date.now() - t0;
  ok('ping/pong 往返', rtt < TIMEOUT, rtt + 'ms');
  console.log('  WebSocket RTT:', rtt + 'ms');

  // 重连令牌稳定
  ok('重连令牌为8位十六进制', /^[0-9a-f]{8}$/.test(ja.token), ja.token);
  const d = client(); await d.ready();
  d.send({ t: 'join', code, token: ja.token });
  const err2 = await d.expect(m => m.t === 'err' || m.t === 'joined');
  ok('在线座位不可被令牌抢占', err2.t === 'err', JSON.stringify(err2));
  d.close();

  a.close(); b.close();
  await wait(200);

  console.log('\n小计 ' + passed + '/' + (passed + failed) + ' 通过');
  console.log('结果：' + (failed === 0 ? '全绿' : '有失败'));
  process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error('测试异常:', e); process.exit(2); });
