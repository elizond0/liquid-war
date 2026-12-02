'use strict';
/**
 * v2.0 三档视口量测 + 断点补扫 + AI 味静态自检
 * 前置：本地服务 8123 或设 LW_URL
 */
const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');
const URL = process.env.LW_URL || 'http://127.0.0.1:8123/index.html';
const BUILD = 'v9.2.0 · 2026-12-02';

(async () => {
  const browser = await puppeteer.launch({ executablePath:'/usr/bin/chromium', args:['--no-sandbox','--disable-dev-shm-usage'] });
  const report = { build: BUILD, viewports: {}, breakpoints: {}, scenario: {}, aiSlop: {}, verdict: {} };
  let pageErrors = 0;
  const main = [
    { name:'mobile', width:390, height:844 },
    { name:'tablet', width:768, height:1024 },
    { name:'desktop', width:1440, height:900 }
  ];
  const shots = path.join(__dirname, 'shots-v2');
  if (!fs.existsSync(shots)) fs.mkdirSync(shots, { recursive:true });

  for (const vp of main) {
    const p = await browser.newPage();
    p.on('pageerror', () => pageErrors++);
    await p.setViewport({ width:vp.width, height:vp.height });
    await p.goto(URL, { waitUntil:'networkidle0' });
    const m = await p.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      footer: document.querySelector('[data-build]')?.textContent || '',
      menuVisible: !document.getElementById('view-menu').classList.contains('hidden'),
      buttons: Array.from(document.querySelectorAll('#view-menu .btn')).map(b => {
        const r = b.getBoundingClientRect(); return { w:Math.round(r.width), h:Math.round(r.height) };
      }),
      sub: getComputedStyle(document.body).fontFamily
    }));
    m.noOverflow = m.scrollWidth <= m.innerWidth + 1;
    m.footerOk = m.footer.indexOf(BUILD) >= 0;
    m.buttonsOk = m.buttons.every(b => b.w >= 24 && b.h >= 24);
    report.viewports[vp.name] = { width:vp.width, height:vp.height, ...m };
    await p.screenshot({ path: path.join(shots, vp.name + '.png'), fullPage:true });
    await p.close();
  }

  // 断点补扫：只查横向溢出
  const widths = [320,360,375,414,700,701,820,821,1024,1920];
  const bp = await browser.newPage();
  bp.on('pageerror', () => pageErrors++);
  for (const w of widths) {
    await bp.setViewport({ width:w, height:850 });
    await bp.goto(URL, { waitUntil:'domcontentloaded' });
    const r = await bp.evaluate(() => ({ sw:document.documentElement.scrollWidth, iw:window.innerWidth }));
    report.breakpoints[w] = { ok: r.sw <= r.iw + 1, sw:r.sw, iw:r.iw };
  }
  await bp.close();

  // 场景契约：用 advance 直接推进逻辑（无头 rAF 节流）
  const p = await browser.newPage();
  p.on('pageerror', () => pageErrors++);
  await p.setViewport({ width:1440, height:900 });
  await p.goto(URL, { waitUntil:'networkidle0' });
  await p.click('#btn-single'); await p.click('#btn-start');
  await new Promise(r => setTimeout(r, 2700));
  const sc = await p.evaluate(() => {
    const G = window.LWGame, w = G.getWorld();
    const t0 = w.tick, c0 = Array.from(w.counts), pos0 = w.teams.map(t => [t.x,t.y]);
    G.advance(150);
    let alive = 0; for (let i=0;i<w.total;i++) if (w.php[i]>=0) alive++;
    const moved = w.teams.slice(1).some((t,i) => Math.abs(t.x-pos0[i+1][0])+Math.abs(t.y-pos0[i+1][1]) > 1);
    return { tickAdvance:w.tick-t0, initialCounts:c0, counts:Array.from(w.counts), total:w.total, alive,
      timeLeft:w.timeLeft, aiMoved:moved, converts:w.stats.converts, n:w.nTeams };
  });
  sc.conserved = sc.alive === sc.total;
  sc.countsSum = sc.counts.reduce((a,b)=>a+b,0);
  sc.countsOk = sc.countsSum === sc.total;
  sc.advanced = sc.tickAdvance === 150;
  sc.timed = sc.timeLeft < 180;
  report.scenario = sc;
  await p.close();

  // AI 味静态自检（源码特征）
  const html = fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
  const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  report.aiSlop = {
    purpleBlueGradient: /linear-gradient|radial-gradient/.test(style),
    singleFont: (style.match(/font-family/g)||[]).length <= 1,
    nestedCards: /box-shadow/.test(style),
    bounceEasing: /cubic-bezier\([^)]*[0-9]{2,}/.test(style),
    glow: /text-shadow|filter:\s*blur/.test(style)
  };
  report.aiSlopPass = !Object.values(report.aiSlop).some(Boolean);
  report.pageErrors = pageErrors;
  report.verdict = {
    mainOk: main.every(v => report.viewports[v.name].noOverflow && report.viewports[v.name].footerOk && report.viewports[v.name].buttonsOk),
    extraOk: Object.values(report.breakpoints).every(b => b.ok),
    scenarioOk: sc.conserved && sc.countsOk && sc.advanced && sc.aiMoved && sc.timed,
    aiSlopOk: report.aiSlopPass,
    pageErrorsOk: pageErrors === 0
  };
  fs.writeFileSync(path.join(__dirname,'viewport-report-v2.json'), JSON.stringify(report,null,2));

  console.log('\n== v9.1.2 三档视口量测 ==');
  main.forEach(v => {
    const m = report.viewports[v.name];
    console.log(`  ${v.name} ${v.width}x${v.height}: 溢出=${!m.noOverflow} 版本戳=${m.footerOk} 按钮=${m.buttonsOk}`);
  });
  console.log('  断点补扫: ' + (report.verdict.extraOk ? '全档无溢出' : '存在溢出'));
  console.log('  场景契约: ' + JSON.stringify({推进:sc.advanced,守恒:sc.conserved,计数:sc.countsOk,AI移动:sc.aiMoved,计时:sc.timed}));
  console.log('  AI 味自检: ' + (report.aiSlopPass?'通过':'未通过'));
  console.log('  页面错误: ' + pageErrors);
  const fail = Object.values(report.verdict).some(v => !v);
  console.log('\n量测结论：' + (fail ? '未通过' : '全绿'));
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('量测异常：', e); process.exit(2); });
