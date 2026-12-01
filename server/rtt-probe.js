// 公网 wss 往返延迟实测（多次采样）
'use strict';
const WebSocket = require('ws');
const url = process.env.WS_URL;
if (!url) { console.error('请设 WS_URL'); process.exit(2); }

function once() {
  return new Promise(resolve => {
    const ws = new WebSocket(url, { handshakeTimeout: 15000 });
    let done = false, t0 = 0;
    const finish = v => { if (done) return; done = true; try { ws.close(); } catch {} resolve(v); };
    ws.on('open', () => { t0 = Date.now(); ws.send(JSON.stringify({ t: 'health' })); });
    ws.on('message', m => {
      try { const msg = JSON.parse(m); if (msg.t === 'health') finish(Date.now() - t0); } catch {}
    });
    ws.on('error', () => finish(-1));
    setTimeout(() => finish(-1), 15000);
  });
}

(async () => {
  const rtts = [];
  for (let i = 0; i < 6; i++) { const r = await once(); rtts.push(r); process.stdout.write(r + ' '); }
  const ok = rtts.filter(x => x > 0);
  const avg = ok.reduce((a, b) => a + b, 0) / (ok.length || 1);
  console.log('\nRTT序列(ms):', rtts.join(', '));
  console.log('成功 ' + ok.length + '/6  平均 ' + avg.toFixed(1) + 'ms  最低 ' + Math.min(...ok) + 'ms  最高 ' + Math.max(...ok) + 'ms');
  const tier = avg < 60 ? '优秀' : avg < 100 ? '可玩' : avg < 150 ? '勉强' : '明显卡顿';
  console.log('体感档位(方案§1.2):', tier);
  process.exit(0);
})();
