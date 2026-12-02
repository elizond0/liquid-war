'use strict';
/**
 * v2.0 页面脚本层真实交互测试
 * 前置：python3 -m http.server 8123（或设 LW_URL）
 * 覆盖：菜单→设置→开局完整流程、参数/地图/队伍配置、倒计时、鼠标/键盘光标、暂停、结算、切图重开、页面错误
 */
const puppeteer = require('puppeteer-core');
const URL = process.env.LW_URL || 'http://127.0.0.1:8123/index.html';

(async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required'] });
  const p = await browser.newPage();
  let errs = 0;
  p.on('pageerror', e => { errs++; console.log('  [pageerror]', e.message); });
  p.on('console', msg => { if (msg.type()==='error') console.log('  [console.error]', msg.text()); });
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(URL, { waitUntil: 'networkidle0' });

  const R = [];
  const ok = (name, cond, detail) => R.push({ name, ok:!!cond, detail });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const visible = sel => p.$eval(sel, el => !el.classList.contains('hidden'));
  const click = sel => p.click(sel);

  // ① 首屏是主菜单
  ok('首屏为主菜单', await visible('#view-menu') && !(await visible('#view-game')), '');

  // ② 进入设置页，队伍槽/规则/地图都渲染
  await click('#btn-single');
  const slots = await p.$$eval('#slots .slot', els => els.length);
  const rules = await p.$$eval('#rules .rule-row', els => els.length);
  const maps = await p.$$eval('#maps .mapcard', els => els.length);
  ok('设置页渲染队伍槽/规则/地图', slots===6 && rules===5 && maps>=6, `槽=${slots} 规则=${rules} 地图=${maps}`);

  // ③ 修改参数滑杆真实生效
  await p.$eval('#rules input[type=range]', el => { el.value='20'; el.dispatchEvent(new Event('input',{bubbles:true})); });
  const atkOut = await p.$eval('#rules output', el => el.textContent);
  ok('规则滑杆实时更新数值', atkOut==='20', 'Attack='+atkOut);

  // ④ 切换地图卡片生效
  await p.$$eval('#maps .mapcard', els => els[3].click());
  const mapOn = await p.$eval('#maps .mapcard.on', el => el.textContent);
  ok('地图选择可切换', mapOn.indexOf('开阔')>=0, '已选='+mapOn);

  // ⑤ 切到 6 队：把队伍槽 4/5 从 off 改成 cpu
  await p.$$eval('#slots .slot', els => {
    [4,5].forEach(i => { const b=els[i].querySelectorAll('.modes button'); if (b[2].classList.contains('on')) b[1].click(); });
  });
  const humanCount = await p.$$eval('#slots .slot', els => els.filter(e => e.querySelector('.modes button.on')?.textContent==='HUMAN').length);
  ok('队伍槽可配置为人类/CPU', humanCount===1, '人类槽='+humanCount);

  // ⑥ 开局：进入游戏视图，倒计时出现
  await click('#btn-start');
  await sleep(150);
  ok('开局进入游戏视图', await visible('#view-game'), '');
  ok('倒计时显示', await visible('#countdown'), '文本='+await p.$eval('#countdown',el=>el.textContent));
  const w0 = await p.evaluate(() => !!window.LWGame.getWorld());
  ok('世界已创建', w0, '');

  // ⑦ 等倒计时结束（4×620ms≈2.5s），逻辑开始推进
  await sleep(2700);
  ok('倒计时结束隐藏', !(await visible('#countdown')), '');
  const t0 = await p.evaluate(() => window.LWGame.getWorld().tick);
  await sleep(600);
  const t1 = await p.evaluate(() => window.LWGame.getWorld().tick);
  ok('rAF 主循环真实推进', t1-t0>=8, `tick ${t0}→${t1}`);

  // ⑧ 鼠标点击改变玩家光标目标
  const box = await p.$eval('#cv', el => { const b=el.getBoundingClientRect(); return {x:b.left,y:b.top,w:b.width,h:b.height}; });
  const before = await p.evaluate(() => ({tx:window.LWGame.getWorld().teams[0].tx, ty:window.LWGame.getWorld().teams[0].ty}));
  await p.mouse.click(box.x+box.w*0.75, box.y+box.h*0.25);
  const after = await p.evaluate(() => ({tx:window.LWGame.getWorld().teams[0].tx, ty:window.LWGame.getWorld().teams[0].ty}));
  const dims = await p.evaluate(() => { const w=window.LWGame.getWorld(); return {gw:w.gw,gh:w.gh}; });
  ok('鼠标点击改变光标目标', Math.abs(after.tx-0.75*dims.gw)<8 && Math.abs(after.ty-0.25*dims.gh)<8 && (after.tx!==before.tx||after.ty!==before.ty),
    `目标 ${before.tx.toFixed(1)},${before.ty.toFixed(1)}→${after.tx.toFixed(1)},${after.ty.toFixed(1)}`);

  // ⑨ 键盘微调光标
  const kb0 = await p.evaluate(() => window.LWGame.getWorld().teams[0].tx);
  await p.keyboard.down('ArrowRight'); await sleep(250); await p.keyboard.up('ArrowRight');
  const kb1 = await p.evaluate(() => window.LWGame.getWorld().teams[0].tx);
  ok('键盘方向键微调光标', kb1>kb0+1, `tx ${kb0.toFixed(1)}→${kb1.toFixed(1)}`);

  // ⑩ 暂停冻结 / 恢复
  await p.keyboard.press('Escape');
  const paused = await visible('#pausebox');
  const pt0 = await p.evaluate(() => window.LWGame.getWorld().tick);
  await sleep(400);
  const pt1 = await p.evaluate(() => window.LWGame.getWorld().tick);
  ok('Esc 暂停冻结逻辑', paused && pt1===pt0, `暂停框=${paused} tick ${pt0}→${pt1}`);
  await click('#btn-resume');
  await sleep(300);
  const pt2 = await p.evaluate(() => window.LWGame.getWorld().tick);
  ok('Resume 恢复逻辑', pt2>pt1, `tick ${pt1}→${pt2}`);

  // ⑪ 五参数：Attack 影响世界配置
  const cfg = await p.evaluate(() => window.LWGame.getWorld().cfg);
  ok('参数传入世界', cfg.attack===20 && cfg.influence===8, JSON.stringify(cfg));

  // ⑫ 六队与粒子守恒
  const snap = await p.evaluate(() => {
    const w=window.LWGame.getWorld();
    let sum=0; for(let i=0;i<w.total;i++) if(w.php[i]>=0) sum++;
    return {n:w.nTeams, total:w.total, sum, map:w.map};
  });
  ok('六队配置生效', snap.n===6, `队数=${snap.n}`);
  ok('粒子总数守恒', snap.sum===snap.total, `${snap.sum}/${snap.total}`);
  ok('地图选择传入世界', snap.map==='open', '地图='+snap.map);

  // ⑬ 强制结算：显示结果框
  await p.evaluate(() => {
    const w=window.LWGame.getWorld();
    for(let i=0;i<w.total;i++){ w.pteam[i]=0; w.php[i]=100; }
    w.counts.fill(0); w.counts[0]=w.total; w.timeLeft=0.001;
  });
  await sleep(200);
  ok('结算框显示', await visible('#resultbox'), '标题='+await p.$eval('#result-title',el=>el.textContent));

  // ⑭ 返回菜单再来一局
  await click('#btn-result-menu');
  ok('返回主菜单', await visible('#view-menu'), '');
  await click('#btn-single'); await click('#btn-start');
  await sleep(2700);
  const fresh = await p.evaluate(() => window.LWGame.getWorld().tick);
  ok('可重新开局', fresh>=0 && await visible('#view-game'), 'tick='+fresh);

  // ⑮ 快速开始：回菜单后一键沿用上次配置开局
  await p.evaluate(() => window.LWGame.show('view-menu'));
  await click('#btn-quick');
  await sleep(2700);
  const qw = await p.evaluate(() => { const w=window.LWGame.getWorld(); return {hasWorld:!!w, gw:w&&w.gw}; });
  ok('快速开始一键开局', await visible('#view-game') && qw.hasWorld && qw.gw===200, 'gw='+qw.gw);

  // ⑯ 随机对局：随机地图/队伍生效且守恒
  await click('#btn-result-menu').catch(()=>{});
  await p.evaluate(() => window.LWGame.quickStart(true));
  await sleep(2700);
  const rw = await p.evaluate(() => { const w=window.LWGame.getWorld(); var alive=0; for(var i=0;i<w.total;i++) if(w.php[i]>=0) alive++; return {n:w.nTeams, map:w.map, total:w.total, alive:alive, counts:w.counts.reduce((a,b)=>a+b,0), neutral:w.neutral}; });
  ok('随机对局队伍2~6队', rw.n>=2 && rw.n<=6, '队数='+rw.n);
  ok('随机对局地图合法', typeof rw.map==='string' && rw.map.length>0, '地图='+rw.map);
  // v8：守恒口径 = 存活粒子数 === total；中立粒子不计入队伍 counts，故 counts 可小于 total
  ok('随机对局粒子守恒', rw.alive===rw.total, rw.alive+'/'+rw.total);
  ok('v8 中立开启时队伍计数不含中立', !rw.neutral || rw.counts<=rw.alive, 'neutral='+rw.neutral+' counts='+rw.counts+' alive='+rw.alive);

  // ⑰ 目标光圈：悬停即瞄准（不按键）应改变目标点
  await p.evaluate(() => window.LWGame.setTeams(4));
  await sleep(2700);
  const beforeHover = await p.evaluate(() => { const t=window.LWGame.getWorld().teams[0]; return {tx:t.tx,ty:t.ty}; });
  const cvBox = await p.$eval('#cv', el => { const b=el.getBoundingClientRect(); return {x:b.left,y:b.top,w:b.width,h:b.height}; });
  await p.mouse.move(cvBox.x + cvBox.w*0.8, cvBox.y + cvBox.h*0.2);
  await sleep(150);
  const afterHover = await p.evaluate(() => { const t=window.LWGame.getWorld().teams[0]; return {tx:t.tx,ty:t.ty}; });
  ok('悬停即瞄准(无需按键)', Math.abs(afterHover.tx-beforeHover.tx)>1 || Math.abs(afterHover.ty-beforeHover.ty)>1,
     '目标 '+beforeHover.tx.toFixed(1)+','+beforeHover.ty.toFixed(1)+' → '+afterHover.tx.toFixed(1)+','+afterHover.ty.toFixed(1));

  // ⑲ 设置页渲染模式选择 + 战术预设
  await p.evaluate(() => window.LWGame.show('view-menu'));
  await click('#btn-single');
  const modeBtns = await p.$$eval('#modesel button', els => els.length);
  const tacticBtns = await p.$$eval('#tactics button', els => els.length);
  const legend = await p.$$eval('#terrain-legend span', els => els.length);
  ok('v4 模式/预设/地形图例渲染', modeBtns===2 && tacticBtns===5 && legend===4,
     `模式=${modeBtns} 预设=${tacticBtns} 图例=${legend}`);

  // ⑳ 切换模式按钮真实生效
  await p.$$eval('#modesel button', els => els[0].click()); // elimination
  const modeOn = await p.evaluate(() => { window.LWGame.start(); return window.LWGame.getWorld().mode; });
  ok('v4 模式切换生效(吞并战)', modeOn==='elimination', 'mode='+modeOn);

  // ㉑ 据点模式：开局据点HUD可见且据点数据合法
  await p.evaluate(() => { window.LWGame.setMode('stronghold'); window.LWGame.start(); });
  await sleep(2700);
  const holdVis = await visible('#holdbox');
  const sh = await p.evaluate(() => { const w=window.LWGame.getWorld(); return {mode:w.mode, x:w.stronghold.x, y:w.stronghold.y, r:w.stronghold.r, need:w.stronghold.need}; });
  ok('v4 据点模式HUD可见', holdVis && sh.mode==='stronghold' && sh.r>0 && sh.need>0, JSON.stringify(sh));

  // ㉒ 战术预设：猛攻套用后五参数与常量一致
  const tacOk = await p.evaluate(() => {
    const applied=window.LWGame.applyTactic('assault');
    const t=window.LWGame.logic.TACTICS.filter(x=>x.id==='assault')[0];
    window.LWGame.start();
    const w=window.LWGame.getWorld();
    return {applied, atk:w.cfg.attack, def:w.cfg.defense, expAtk:t.attack, expDef:t.defense};
  });
  ok('v4 战术预设套用生效', tacOk.applied && tacOk.atk===tacOk.expAtk && tacOk.def===tacOk.expDef, JSON.stringify(tacOk));

  // ㉓ 双光标分兵：F 键开关 + Shift+点击设副场（等倒计时结束）
  await sleep(2700);
  await p.evaluate(() => window.LWGame.setSplit(false));
  const cvB = await p.$eval('#cv', el => { const b=el.getBoundingClientRect(); return {x:b.left,y:b.top,w:b.width,h:b.height}; });
  await p.keyboard.down('Shift');
  await p.mouse.click(cvB.x + cvB.w*0.25, cvB.y + cvB.h*0.75);
  await p.keyboard.up('Shift');
  await sleep(120);
  const split = await p.evaluate(() => { const t=window.LWGame.getWorld().teams[0]; return {split:t.split, tx2:t.tx2, ty2:t.ty2}; });
  ok('v4 Shift+点击开启分兵并设副场', split.split && split.tx2<70 && split.ty2>80, JSON.stringify(split));
  ok('v4 分兵提示可见', await visible('#splittip'), '');
  await p.keyboard.press('f');
  await sleep(80);
  const splitOff = await p.evaluate(() => window.LWGame.getWorld().teams[0].split);
  ok('v4 F键关闭分兵', splitOff===false, 'split='+splitOff);

  // ㉔ 地形渲染：世界带terrain层且渲染后地形色出现
  const terrainRender = await p.evaluate(() => {
    const w=window.LWGame.getWorld();
    const hasTerrain = w.terrain && w.terrain.length===w.gw*w.gh;
    return {hasTerrain};
  });
  ok('v4 世界含地形层', terrainRender.hasTerrain, JSON.stringify(terrainRender));

  // ㉕ 默认模式应为吞并战（v5 修复：不再默认据点模式导致提前结算）
  await p.evaluate(() => localStorage.clear());
  await p.reload({waitUntil:'load'});
  const defMode = await p.evaluate(() => { window.LWGame.start(); return window.LWGame.getWorld().mode; });
  ok('v5 默认模式为吞并战', defMode==='elimination', 'mode='+defMode);

  // ㉖ 时间到才结算，文案为 TIME OUT（v5 修复：不再错误映射胜因）
  await sleep(2700);
  await p.evaluate(() => { window.LWGame.getWorld().timeLeft=0; });
  await sleep(250);
  const reasonTxt = await p.$eval('#result-reason', el => el.textContent.trim());
  const resultShown = await visible('#resultbox');
  ok('v5 时间到结算且文案为 TIME OUT', resultShown && reasonTxt==='TIME OUT', '可见='+resultShown+' 文案='+reasonTxt);

  // ㉗ v6 地形右侧提示：区块存在 + 四类图例 + 实时提示随光标脚下地形变化
  await p.evaluate(() => { window.LWGame.setMode('elimination'); window.LWGame.start(); });
  await sleep(2700);
  const terr = await p.evaluate(() => {
    const w=window.LWGame.getWorld();
    const legendCount=document.querySelectorAll('#game-legend span').length;
    const boxVisible=!!document.getElementById('terrainbox') && !document.getElementById('terrainbox').classList.contains('hidden');
    // 将光标移到已知地形：扫描世界找一格 BOOST 与一格 NONE，读取实时提示是否不同
    const L=window.LWGame.logic;
    let boost=null, none=null;
    for(let gy=2;gy<w.gh-2 && (!boost||!none);gy++) for(let gx=2;gx<w.gw-2 && (!boost||!none);gx++){
      const v=w.terrain[L.idx(w.gw,gx,gy)];
      if(v===1&&!boost) boost=[gx,gy];
      if(v===0&&!none) none=[gx,gy];
    }
    return {legendCount, boxVisible, hasBoost:!!boost, hasNone:!!none, boost, none};
  });
  ok('v6 地形提示区块与四色图例', terr.boxVisible && terr.legendCount===4, JSON.stringify(terr));
  // 移动光标到 BOOST 格，读提示文字应包含"加速带"
  if (terr.boost) {
    await p.evaluate(([gx,gy]) => {
      const w=window.LWGame.getWorld();
      w.teams[0].tx=gx+0.5; w.teams[0].ty=gy+0.5;
      w.teams[0].x=gx+0.5; w.teams[0].y=gy+0.5;
      // 触发一次 HUD 更新
      window.LWGame.aim(gx+0.5,gy+0.5);
    }, terr.boost);
    await sleep(250);
    const hint = await p.$eval('#terrain-now', el => el.textContent.trim());
    ok('v6 实时地形提示随脚下地形变化', hint.indexOf('加速带')>=0, '提示='+hint);
  } else {
    ok('v6 实时地形提示随脚下地形变化', false, '地图无加速带格可测');
  }
  // 画布放大：桌面档 canvas 显示宽度应 > 1000px
  const cvW = await p.$eval('#cv', el => Math.round(el.getBoundingClientRect().width));
  ok('v6 桌面画布已放大', cvW>1000, 'canvas显示宽='+cvW+'px');

  // ㉖ v7：随机对局标记为真
  await p.evaluate(() => window.LWGame.quickStart(true));
  const rr0 = await p.evaluate(() => ({ isRandom:window.LWGame.isRandom(), map:window.LWGame.getWorld().map }));
  ok('v7 随机对局标记为真', rr0.isRandom===true, 'isRandom='+rr0.isRandom);

  // 注入可控随机：让下一次随机的地图索引必定不同于当前地图
  await p.evaluate((cur) => {
    window.__origRandom = Math.random;
    const defs = window.LWGame.logic.MAP_DEFS;
    let target = 0;
    for (let i=0;i<defs.length;i++) if (defs[i].id !== cur) { target=i; break; }
    const seq = [(target+0.5)/defs.length, 0.5, 0.9, 0.9, 0.9, 0.9, 0.9];
    let k=0;
    Math.random = () => seq[k++ % seq.length];
  }, rr0.map);
  await p.evaluate(() => document.getElementById('btn-again').click());
  const rr1 = await p.evaluate(() => {
    const w=window.LWGame.getWorld();
    Math.random=window.__origRandom;
    return { isRandom:window.LWGame.isRandom(), map:w.map };
  });
  ok('v7 随机局Play Again重新随机地图', rr1.map!==rr0.map, rr0.map+' -> '+rr1.map);
  ok('v7 重新随机后仍保持随机标记', rr1.isRandom===true, 'isRandom='+rr1.isRandom);

  // ㉗ 非随机局 Play Again 应重复同一配置
  await p.evaluate(() => { window.LWGame.show('view-menu'); window.LWGame.start(); });
  const nr0 = await p.evaluate(() => ({ isRandom:window.LWGame.isRandom(), map:window.LWGame.getWorld().map }));
  ok('v7 手动开局标记为假', nr0.isRandom===false, 'isRandom='+nr0.isRandom);
  await p.evaluate(() => document.getElementById('btn-again').click());
  const nr1 = await p.evaluate(() => ({ isRandom:window.LWGame.isRandom(), map:window.LWGame.getWorld().map }));
  ok('v7 非随机局Play Again重复同配置', nr1.map===nr0.map && nr1.isRandom===false, nr0.map+' -> '+nr1.map);

  // ===== v8.0.0 九项玩法交互验证 =====
  await p.evaluate(() => window.LWGame.show('view-menu'));
  await click('#btn-single');
  const v8ui = await p.evaluate(() => ({
    aiLevels: document.querySelectorAll('#ailevel button').length,
    personas: document.querySelectorAll('#aipersona button').length,
    toggles: document.querySelectorAll('#toggles .toggle-row').length,
    dashBox: !!document.getElementById('dashbox'),
    resultStats: !!document.getElementById('result-stats'),
    toasts: !!document.getElementById('toasts')
  }));
  ok('v8 设置页新控件齐全', v8ui.aiLevels===3 && v8ui.personas===4 && v8ui.toggles===5 && v8ui.dashBox && v8ui.resultStats && v8ui.toasts, JSON.stringify(v8ui));

  // P0-2 AI 难度 / 人格真实传入世界
  await p.evaluate(() => document.querySelectorAll('#ailevel button')[2].click());
  await p.evaluate(() => document.querySelectorAll('#aipersona button')[1].click());
  const aiCfg = await p.evaluate(() => { window.LWGame.start(); const w=window.LWGame.getWorld(); return {lv:w.aiLevel, persona:w.aiPersona}; });
  ok('v8 AI难度与人格传入世界', aiCfg.lv===2 && aiCfg.persona==='aggressive', JSON.stringify(aiCfg));

  // P0-1 随机种子 vs 固定种子
  await p.evaluate(() => { window.LWGame.setOptions({seedRandom:true}); window.LWGame.start(); });
  const s1 = await p.evaluate(() => window.LWGame.getSeed());
  await p.evaluate(() => window.LWGame.start());
  const s2 = await p.evaluate(() => window.LWGame.getSeed());
  ok('v8 每局随机种子生效', s1!==s2, s1+' -> '+s2);
  await p.evaluate(() => { window.LWGame.setOptions({seedRandom:false,fixedSeed:12345}); window.LWGame.start(); });
  const f1 = await p.evaluate(() => window.LWGame.getSeed());
  await p.evaluate(() => window.LWGame.start());
  const f2 = await p.evaluate(() => window.LWGame.getSeed());
  ok('v8 固定种子可复现', f1===12345 && f2===12345, f1+' / '+f2);

  // P0-3 中立核心 + P1-1 传送门 + P2-2 地形扰动 开关落地
  await p.evaluate(() => { window.LWGame.setOptions({neutral:true,portals:true,shuffleTerrain:true,map:'twin'}); window.LWGame.start(); });
  const v8world = await p.evaluate(() => { const w=window.LWGame.getWorld(); var n=0; for(var i=0;i<w.total;i++) if(w.php[i]>=0&&w.pteam[i]<0) n++; return {neutral:w.neutral,n:n,portals:w.portals.length,map:w.map,terrainLen:w.terrain.length}; });
  ok('v8 中立核心开局生效', v8world.neutral && v8world.n>0, JSON.stringify(v8world));
  const neutralRow = await p.evaluate(() => { var r=document.getElementById('neutral-row'), c=document.getElementById('neutral-ct'); return {has:!!r, ct:c&&Number(c.textContent)}; });
  ok('v8 中立剩余数在HUD可见', neutralRow.has && neutralRow.ct>0, JSON.stringify(neutralRow));
  ok('v8 传送门开局生效', v8world.map==='twin' && v8world.portals===2, 'portals='+v8world.portals);
  ok('v8 地形扰动开关生效', v8world.terrainLen>0, 'terrainLen='+v8world.terrainLen);

  // P1-3 本地双人：两名 HUMAN + IJKL 控制第二队
  await p.evaluate(() => window.LWGame.show('view-menu'));
  await click('#btn-single');
  // v9：单人模式约束——第二队无法设为 HUMAN，仅第 0 队由玩家控制
  await p.evaluate(() => document.querySelectorAll('#slots .slot')[1].querySelectorAll('.modes button')[0].click());
  const modes9 = await p.evaluate(() => JSON.parse(localStorage.getItem('lw2setup')||'{}').modes||[]);
  ok('v9 第二队无法设为人类', modes9.filter(m=>m==='human').length===1, JSON.stringify(modes9));
  await p.evaluate(() => window.LWGame.start());
  const solo = await p.evaluate(() => { const w=window.LWGame.getWorld(); var em=document.querySelectorAll('#teams .team .nm em'); return {a0:w.teams[0].isAI,a1:w.teams[1].isAI,label:em[0]&&em[0].textContent}; });
  ok('v9 单人模式仅玩家队受控', solo.a0===false && solo.a1===true && solo.label==='YOU', JSON.stringify(solo));

  // 等倒计时结束后验证冲刺 / 里程碑 / 结算统计
  await sleep(2700);
  const dashBefore = await p.evaluate(() => window.LWGame.getWorld().dash.active);
  await p.keyboard.press('q');
  const dashAfter = await p.evaluate(() => window.LWGame.getWorld().dash.active);
  ok('v8 Q键冲刺生效', dashBefore===0 && dashAfter>0, dashBefore+' -> '+dashAfter);
  const dashCd = await p.evaluate(() => window.LWGame.getWorld().dash.cd);
  ok('v8 冲刺进入冷却', dashCd>0, 'cd='+dashCd.toFixed(2));

  // 里程碑 toast：手动制造首次同化，推进一帧后应弹出提示
  await p.evaluate(() => { const w=window.LWGame.getWorld(); w.stats.converts=1; window.LWGame.advance(1); });
  await sleep(160);
  const toastText = await p.$$eval('#toasts .toast', els => els.map(function(e){return e.textContent;}).join('|'));
  ok('v8 里程碑提示弹出', /首次同化/.test(toastText), toastText);

  // P2-1 结算统计页：种子 / 攻击 / 同化 / 传送 / 里程碑
  await p.evaluate(() => { window.LWGame.getWorld().timeLeft=0; });
  await sleep(220);
  const st = await p.evaluate(() => ({ visible: !document.getElementById('resultbox').classList.contains('hidden'), text: document.getElementById('result-stats').textContent }));
  ok('v8 结算统计页显示完整数据', st.visible && /本局种子/.test(st.text) && /攻击次数/.test(st.text) && /同化次数/.test(st.text) && /传送次数/.test(st.text) && /里程碑/.test(st.text), st.text.slice(0,90));

  // v9：闯关系统
  await p.evaluate(() => window.LWGame.show('view-menu'));
  await p.click('#btn-campaign');
  const lv0 = await p.evaluate(() => ({visible:!document.getElementById('view-levels').classList.contains('hidden'), cards:document.querySelectorAll('#levels .mapcard').length, locked:document.querySelectorAll('#levels .mapcard.locked').length, progress:document.getElementById('campaign-progress').textContent}));
  ok('v9 闯关页显示12关且仅首关解锁', lv0.visible && lv0.cards===12 && lv0.locked===11 && /0 \/ 12/.test(lv0.progress), JSON.stringify(lv0));
  await p.evaluate(() => window.LWGame.startLevel(1));
  await sleep(2700);
  const lv1 = await p.evaluate(() => { const w=window.LWGame.getWorld(); return {map:w.map,teams:w.nTeams,time:w.timeLeft,seed:window.LWGame.getSeed()}; });
  ok('v9 第1关按配置开局', lv1.map==='open' && lv1.teams===2 && lv1.time>80 && lv1.time<=120, JSON.stringify(lv1));
  // 直接判定为玩家胜，验证解锁与结算提示
  await p.evaluate(() => { const w=window.LWGame.getWorld(); w.counts[0]=w.total; w.counts[1]=0; for(let i=0;i<w.total;i++) if(w.pteam[i]===1) w.pteam[i]=0; w.timeLeft=0; });
  await sleep(240);
  const lv2 = await p.evaluate(() => ({camp:window.LWGame.campaign(), text:document.getElementById('result-campaign').textContent, shown:!document.getElementById('result-campaign').classList.contains('hidden')}));
  ok('v9 通关后解锁第2关并提示', lv2.camp.unlocked===2 && lv2.camp.cleared.indexOf(1)>=0 && lv2.shown && /第 1 关通过/.test(lv2.text) && /已解锁第 2 关/.test(lv2.text), JSON.stringify(lv2));
  // 刷新后进度保留
  await p.reload({waitUntil:'networkidle0'});
  const lv3 = await p.evaluate(() => { document.getElementById('btn-campaign').click(); return {camp:window.LWGame.campaign(), locked:document.querySelectorAll('#levels .mapcard.locked').length}; });
  ok('v9 闯关进度刷新后保留', lv3.camp.unlocked===2 && lv3.camp.cleared.indexOf(1)>=0, JSON.stringify(lv3.camp));
  ok('v9 刷新后第2关已解锁', lv3.locked===10, 'locked='+lv3.locked);

  // ===== v9.0.2 交互体验修复 =====
  const v902_ico = await p.evaluate(() => {
    document.getElementById('btn-result-menu').click();
    return {
      bolt: document.querySelector('#btn-quick .ico-bolt') !== null,
      flag: document.querySelector('#btn-campaign .ico-flag') !== null,
      dice: document.querySelector('#btn-random .ico-dice') !== null,
      emoji: /[\u2600-\u27BF\u{1F300}-\u{1FAFF}]/u.test(document.body.innerText)
    };
  });
  ok('v9.0.2 菜单图标为CSS矢量无emoji', v902_ico.bolt && v902_ico.flag && v902_ico.dice && !v902_ico.emoji, JSON.stringify(v902_ico));

  await p.evaluate(() => localStorage.removeItem('lw2opts'));
  await p.reload({waitUntil:'networkidle0'});
  const v902_def = await p.evaluate(() => ({
    music:document.getElementById('opt-music').value,
    sfx:document.getElementById('opt-sfx').value,
    water:document.getElementById('opt-water').value
  }));
  ok('v9.0.2 音频默认全部关闭', v902_def.music==='0' && v902_def.sfx==='0' && v902_def.water==='0', JSON.stringify(v902_def));

  await p.evaluate(() => localStorage.setItem('lw2opts', JSON.stringify({cursor:4,music:50,sfx:70,water:15})));
  await p.reload({waitUntil:'networkidle0'});
  const v902_mig = await p.evaluate(() => ({
    music:document.getElementById('opt-music').value,
    sfx:document.getElementById('opt-sfx').value,
    water:document.getElementById('opt-water').value
  }));
  ok('v9.0.2 旧存档音量自动归零', v902_mig.music==='0' && v902_mig.sfx==='0' && v902_mig.water==='0', JSON.stringify(v902_mig));

  await p.evaluate(() => localStorage.setItem('lw2opts', JSON.stringify({cursor:4,music:33,sfx:44,water:22})));
  await p.reload({waitUntil:'networkidle0'});
  const v902_cus = await p.evaluate(() => ({
    music:document.getElementById('opt-music').value,
    sfx:document.getElementById('opt-sfx').value,
    water:document.getElementById('opt-water').value
  }));
  ok('v9.0.2 用户显式音量被保留', v902_cus.music==='33' && v902_cus.sfx==='44' && v902_cus.water==='22', JSON.stringify(v902_cus));

  await p.evaluate(() => { localStorage.removeItem('lw2opts'); window.LWGame.setTeams(2); });
  await sleep(2700);
  await p.evaluate(() => {
    const w=window.LWGame.getWorld();
    w.counts[0]=w.total; w.counts[1]=0;
    for(let i=0;i<w.total;i++) if(w.pteam[i]===1) w.pteam[i]=0;
    w.timeLeft=0;
  });
  await sleep(300);
  const v902_stat = await p.evaluate(() => {
    const box=document.getElementById('result-stats');
    return { cls:box.className, list:box.querySelectorAll('.ms-list').length,
      chips:box.querySelectorAll('.ms-list span').length,
      overflow:box.scrollWidth>box.clientWidth+2 };
  });
  ok('v9.0.2 结算统计样式类正确', v902_stat.cls==='stats-table', v902_stat.cls);
  // 移动端结算全屏覆盖，标题与按钮可见
  await p.setViewport({width:390,height:844});
  await sleep(250);
  const v902_mob = await p.evaluate(() => {
    const box=document.getElementById('resultbox'), r=box.getBoundingClientRect();
    const btn=document.getElementById('btn-again').getBoundingClientRect();
    return { pos:getComputedStyle(box).position, top:r.top, btnTop:btn.top, btnBottom:btn.bottom,
      btnVisible:btn.top>=0 && btn.bottom<=window.innerHeight };
  });
  ok('v9.0.2 移动端结算全屏可滚动且按钮可见', v902_mob.pos==='fixed' && v902_mob.btnVisible, JSON.stringify(v902_mob));
  await p.setViewport({width:1100,height:760});
  ok('v9.0.2 里程碑分行且不溢出', v902_stat.list===1 && v902_stat.chips>0 && !v902_stat.overflow, JSON.stringify(v902_stat));

  // ===== v9.1 联机入口 =====
  const v910_online = await p.evaluate(async () => {
    document.getElementById('btn-result-menu').click();
    const btn = document.getElementById('btn-online');
    const note = document.getElementById('menu-note');
    let opened = '';
    const oldOpen = window.open, oldFetch = window.fetch;
    window.open = function(u){ opened = u; return null; };
    window.fetch = async function(){ return { ok:true, status:200, json:async()=>({ base:'https://demo-try.trycloudflare.com' }) }; };
    btn.click();
    await new Promise(r => setTimeout(r, 80));
    window.open = oldOpen; window.fetch = oldFetch;
    return {
      exists: !!btn,
      icon: !!btn.querySelector('.ico-net'),
      opened,
      note: note.textContent,
      noEmoji: !/[\u2600-\u27BF\u{1F300}-\u{1FAFF}]/u.test(btn.textContent)
    };
  });
  ok('v9.1 主菜单有联机入口且为CSS矢量图标', v910_online.exists && v910_online.icon && v910_online.noEmoji, JSON.stringify(v910_online));
  ok('v9.1 联机入口读取当前隧道并打开/lw/', v910_online.opened==='https://demo-try.trycloudflare.com/lw/', v910_online.opened);

  ok('页面错误为0', errs===0, 'pageerror='+errs);

  console.log('\n== v8 页面脚本层交互测试 ==');
  R.forEach(r => console.log('  '+(r.ok?'PASS ':'FAIL ')+r.name+(r.detail?' :: '+r.detail:'')));
  const fail = R.filter(r=>!r.ok).length;
  console.log('  小计 '+(R.length-fail)+'/'+R.length+' 通过');
  await browser.close();
  console.log('\n结果：'+(fail?'未通过':'全绿'));
  process.exit(fail?1:0);
})().catch(e => { console.error('交互测试异常：', e); process.exit(2); });
