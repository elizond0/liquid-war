// Liquid War 联机权威服务端（第一阶段 MVP）
// 铁律：服务端持有唯一 world；客户端只发输入，收快照渲染。粒子守恒、确定性内核、固定步长全部复用 LW2。
'use strict';

const L = require('./lw-core.js');
const WebSocket = require('ws');

const STEP = 1 / 60;            // 固定步长 60Hz，与前端一致
const SNAPSHOT_HZ = 5;          // 快照广播 5Hz（配合客户端插值，降低 Quick Tunnel 队列压力）
const ROOM_TTL = 30 * 60 * 1000; // 空房间 30 分钟后回收
const MAX_ROOMS = 200;
// 背压保护：慢连接不能无限排队，否则 ping/pong 和快照都会被排到几十秒后。
const MAX_SEND_BUFFER = Number(process.env.MAX_SEND_BUFFER || 256 * 1024); // 单连接缓冲超过阈值时跳过快照
const STALE_SNAPSHOT_MS = Number(process.env.STALE_SNAPSHOT_MS || 5000);    // 连续跳过超过阈值则断开，让客户端明确提示重连

const rooms = new Map();          // code -> room
let roomSeq = 0;

function log(...a) { console.log('[LW]', new Date().toISOString(), ...a); }

function genCode() {
  // 6 位无歧义大写码，去掉 0/O/1/I
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

function newRoom(opts) {
  const code = genCode();
  const seed = (opts.seed !== undefined) ? (opts.seed >>> 0) : (Math.random() * 0xffffffff) >>> 0;
  const map = opts.map || 'classic';
  const world = L.createWorld({
    teams: opts.teams || 2,
    map,
    seed,
    mode: 'elimination',
    attack: opts.attack, defense: opts.defense, health: opts.health,
    influence: opts.influence, army: opts.army
  });
  // 联机：前两个座位是玩家，关闭其 AI；其余（若 teams>2）仍由 AI 接管
  for (let t = 0; t < Math.min(2, world.nTeams); t++) world.teams[t].isAI = false;
  const room = {
    code, seed, map, world,
    players: [],               // [{ws, seat, token}]
    tick: 0,
    created: Date.now(),
    lastActive: Date.now(),
    timer: null,
    inputs: [{ x: 0, y: 0 }, { x: 0, y: 0 }], // 各座位最新目标点
    started: false
  };
  // 初始化输入目标为各自出生点
  for (let t = 0; t < 2 && t < world.nTeams; t++) {
    room.inputs[t] = { x: world.teams[t].x, y: world.teams[t].y };
  }
  rooms.set(code, room);
  log('房间创建', code, 'seed=' + seed, 'map=' + map);
  return room;
}

function seatToken(room, seat) {
  // 重连令牌：房间码 + 座位 + 种子派生，掉线后凭码与令牌回座
  let h = 2166136261 >>> 0;
  const src = room.code + ':' + seat + ':' + room.seed;
  for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return ('00000000' + h.toString(16)).slice(-8);
}

function startRoom(room) {
  if (room.timer) return;
  room.started = true;
  room.timer = setInterval(() => {
    const w = room.world;
    if (w.result && w.result.over) { broadcast(room, { t: 'end', result: w.result, tick: room.tick }); return; }
    // 服务端权威推进：把最新输入写进玩家光标目标，再逐固定步推进内核
    for (let t = 0; t < 2 && t < w.nTeams; t++) {
      const tm = w.teams[t];
      tm.tx = room.inputs[t].x;
      tm.ty = room.inputs[t].y;
      // team 0 由内核 movePlayerCursor 推进；其余玩家座位由服务端显式推进
      if (t > 0 && tm.isAI === false) L.moveCursorToward(w, tm, tm.tx, tm.ty, STEP, 1);
    }
    L.step(w, STEP);
    room.tick++;
    room.lastActive = Date.now();
  }, 1000 / 60);
  log('房间开始推进', room.code);
}

function snapshot(room) {
  const w = room.world;
  // 轻量快照：各队光标 + 计数 + 队伍归属数组（粒子守恒由服务端保证，客户端仅渲染）
  const teams = [];
  for (let t = 0; t < w.nTeams; t++) {
    const tm = w.teams[t];
    teams.push({
      x: +tm.x.toFixed(2), y: +tm.y.toFixed(2),
      gx: tm.gx, gy: tm.gy,
      active: w.active[t] || 0,
      color: tm.color, name: tm.name
    });
  }
  // v9.2：粒子数组改为 Uint8 + base64。当前网格 200x125，坐标单字节可容纳。
  // 相比 JSON 数组，单帧从约 56.6KiB 降到约 31KiB，显著降低慢连接排队概率。
  const pteam = new Uint8Array(w.total);
  const px = new Uint8Array(w.total);
  const py = new Uint8Array(w.total);
  const hpLv = new Uint8Array(w.total);
  for (let i = 0; i < w.total; i++) {
    pteam[i] = w.pteam[i] < 0 ? 255 : w.pteam[i];
    px[i] = Math.max(0, Math.min(255, Math.floor(w.px[i])));
    py[i] = Math.max(0, Math.min(255, Math.floor(w.py[i])));
    hpLv[i] = w.php[i] < 0 ? 0 : Math.min(6, Math.floor(w.php[i] / (L.MAX_HP - 1) * 6));
  }
  return {
    t: 'snap', tick: room.tick, clock: +w.clock.toFixed(1),
    gw: w.gw, gh: w.gh, teams,
    counts: Array.from(w.counts || []),
    total: w.total,
    enc: 'u8b64',
    pteam: Buffer.from(pteam).toString('base64'),
    px: Buffer.from(px).toString('base64'),
    py: Buffer.from(py).toString('base64'),
    hpLv: Buffer.from(hpLv).toString('base64'),
    result: w.result && w.result.over ? w.result : null
  };
}

function send(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function broadcast(room, obj) {
  const msg = JSON.stringify(obj);
  const now = Date.now();
  for (const p of room.players) {
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) continue;
    // 慢连接保护：缓冲堆积时不再塞新快照，避免 ping/pong 被排到几十秒后。
    // 客户端会在 2 秒无快照时提示卡顿，超过 6 秒自动回大厅。
    if (p.ws.bufferedAmount > MAX_SEND_BUFFER) {
      if (!p.stalledAt) p.stalledAt = now;
      if (now - p.stalledAt > STALE_SNAPSHOT_MS) {
        log('慢连接断开', room.code, 'seat=' + p.seat, 'buffered=' + p.ws.bufferedAmount);
        try { p.ws.close(4008, 'SNAPSHOT_BACKPRESSURE'); } catch (e) {}
      }
      continue;
    }
    p.stalledAt = 0;
    p.ws.send(msg);
  }
}

function snapshotLoop() {
  setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      if (room.players.length > 0) {
        broadcast(room, snapshot(room));
        room.lastActive = now;
      } else if (now - room.lastActive > ROOM_TTL) {
        if (room.timer) clearInterval(room.timer);
        rooms.delete(code);
        log('房间回收', code);
      }
    }
  }, 1000 / SNAPSHOT_HZ);
}

function cleanupRoom(room) {
  if (room.timer) { clearInterval(room.timer); room.timer = null; }
  rooms.delete(room.code);
  log('房间销毁', room.code);
}

function handleMessage(room, player, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  const w = room.world;
  switch (msg.t) {
    case 'input': {
      // 服务端权威：只接受目标点，且做范围钳制；忽略一切粒子/血量字段
      const x = Math.max(0, Math.min(w.gw, Number(msg.x) || 0));
      const y = Math.max(0, Math.min(w.gh, Number(msg.y) || 0));
      room.inputs[player.seat] = { x, y };
      room.lastActive = Date.now();
      break;
    }
    case 'dash': {
      // 第一阶段：冲刺作为内核之外的服务端标记，后续阶段接入 w.dash
      break;
    }
    case 'ping': {
      send(player.ws, { t: 'pong', c: msg.c, s: Date.now() });
      break;
    }
    case 'leave': {
      detach(room, player);
      break;
    }
  }
}

function detach(room, player) {
  const i = room.players.indexOf(player);
  if (i >= 0) room.players.splice(i, 1);
  if (room.players.length === 0) {
    if (room.timer) { clearInterval(room.timer); room.timer = null; }
    room.started = false;
    // 不立即销毁，留重连窗口
    log('房间空置（保留重连窗口）', room.code);
  }
}

function onConnection(ws) {
  let room = null, player = null;
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { send(ws, { t: 'err', m: 'bad json' }); return; }

    if (!room) {
      // 握手：create / join
      if (msg.t === 'create') {
        if (rooms.size >= MAX_ROOMS) { send(ws, { t: 'err', m: 'server full' }); return; }
        room = newRoom(msg.opts || {});
        const seat = 0;
        player = { ws, seat, token: seatToken(room, seat) };
        room.players.push(player);
        send(ws, { t: 'joined', code: room.code, seat, token: player.token, seed: room.seed, map: room.map });
        send(ws, snapshot(room));
      } else if (msg.t === 'join') {
        const code = String(msg.code || '').toUpperCase();
        room = rooms.get(code);
        if (!room) { send(ws, { t: 'err', m: 'no such room' }); room = null; return; }
        if (room.players.length >= 2) { send(ws, { t: 'err', m: 'room full' }); room = null; return; }
        // 重连：令牌匹配则回原座位；否则占空位
        let seat = room.players.length === 0 ? 0 : 1;
        if (msg.token) {
          for (const p of room.players) { /* 已在线座位不可抢占 */ }
          const cand = [0, 1].find(s => seatToken(room, s) === msg.token);
          if (cand !== undefined && !room.players.some(p => p.seat === cand)) seat = cand;
        }
        player = { ws, seat, token: seatToken(room, seat) };
        room.players.push(player);
        send(ws, { t: 'joined', code: room.code, seat, token: player.token, seed: room.seed, map: room.map });
        send(ws, snapshot(room));
        if (room.players.length >= 2) startRoom(room);
      } else if (msg.t === 'health') {
        send(ws, { t: 'health', ok: true, rooms: rooms.size, uptime: process.uptime() });
      } else {
        send(ws, { t: 'err', m: 'handshake required' });
      }
      return;
    }
    handleMessage(room, player, raw);
  });

  ws.on('close', () => {
    if (room && player) detach(room, player);
  });
  ws.on('error', () => { /* ignore transport errors */ });
}

const PORT = Number(process.env.PORT || 8788);
// v9.1：默认只听本机回环。公网经 Caddy 的 /lw/ws 路径进入，不把服务裸奔到宿主网络。
const HOST = process.env.HOST || '127.0.0.1';
const server = new WebSocket.Server({ host: HOST, port: PORT, path: '/ws' });

// 健康检查 HTTP（便于隧道探活）
const http = require('http');
const healthServer = http.createServer((req, res) => {
  if (req.url && req.url.startsWith('/health')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    let slow = 0, players = 0, maxBuffered = 0;
    for (const room of rooms.values()) for (const p of room.players) {
      players++;
      const b = p.ws ? p.ws.bufferedAmount : 0;
      if (b > maxBuffered) maxBuffered = b;
      if (b > MAX_SEND_BUFFER) slow++;
    }
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, players, slow, maxBuffered, limit: MAX_SEND_BUFFER, uptime: +process.uptime().toFixed(1), tickEngine: '60Hz' }));
  } else {
    res.writeHead(404); res.end('not found');
  }
});
const HEALTH_PORT = Number(process.env.HEALTH_PORT || 8789);
healthServer.listen(HEALTH_PORT, HOST, () => log('健康检查 HTTP 监听', HOST + ':' + HEALTH_PORT));

server.on('connection', onConnection);
snapshotLoop();
log('WebSocket 服务启动 ws://' + HOST + ':' + PORT + '/ws');

module.exports = { rooms, newRoom, cleanupRoom };
