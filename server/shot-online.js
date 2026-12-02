// 联机演示页浏览器实测：两个客户端创建/加入房间，截图验证渲染
'use strict';
const puppeteer = require('puppeteer-core') ;
const http = require('http');

const HTTP = process.env.HTTP || 'http://127.0.0.1:8788';
const PAGE = process.env.PAGE || 'http://127.0.0.1:8790/online.html';

function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }

(async () => {
  const browser = await puppeteer.launch({ executablePath:'/usr/bin/chromium', args:['--no-sandbox','--disable-dev-shm-usage'], headless:true });
  const errors = [];
  const a = await browser.newPage();
  await a.setViewport({width:1200,height:820});
  a.on('pageerror', e => errors.push('A:'+e.message));
  await a.goto(PAGE, {waitUntil:'networkidle0'});

  // A 创建房间
  await a.click('#btn-create');
  await sleep(Number(process.env.WAIT_CREATE || 5000));
  const code = await a.$eval('#rm-code', el => el.textContent);
  console.log('A 房间码:', code);

  // B 加入
  const b = await browser.newPage();
  await b.setViewport({width:1200,height:820});
  b.on('pageerror', e => errors.push('B:'+e.message));
  await b.goto(PAGE, {waitUntil:'networkidle0'});
  await b.click('#code');
  await b.keyboard.type(code);
  await b.click('#btn-join');
  await sleep(Number(process.env.WAIT_JOIN || 6000));
  const bstate = await b.evaluate(() => ({conn:document.getElementById('conn').textContent, seat:document.getElementById('rm-seat').textContent, code:document.getElementById('rm-code').textContent, status:document.getElementById('battle-status').textContent, lobby:document.getElementById('lobby-status').textContent}));
  console.log('B状态:', JSON.stringify(bstate));
  // 确认房间是否已推进（两端都在线）
  const both = await a.evaluate(() => document.getElementById('battle-status').textContent);
  console.log('B加入后A状态:', both);

  // A 移动鼠标驱动光标
  await a.mouse.move(600, 300);
  await b.mouse.move(300, 300);
  await sleep(Number(process.env.WAIT_MOVE || 4000));

  const state = await a.evaluate(() => ({
    seat: document.getElementById('rm-seat').textContent,
    tick: document.getElementById('rm-tick').textContent,
    status: document.getElementById('battle-status').textContent,
    forces: document.getElementById('forces').innerText.replace(/\n/g,' | ')
  }));
  console.log('A 状态:', JSON.stringify(state));
  console.log('pageerror:', errors.length ? errors.join('; ') : '0');

  await a.screenshot({path:'/workspace/liquid-war/shots-v2/online-a.png'});
  await b.screenshot({path:'/workspace/liquid-war/shots-v2/online-b.png'});
  console.log('截图已保存');

  await browser.close();
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error('异常:', e.message); process.exit(2); });
