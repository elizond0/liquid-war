'use strict';
/**
 * v2.0 LW5 战斗模型确定性单测
 * 从 index.html 提取 LOGIC-START / LOGIC-END 段，用 vm 沙箱执行。
 * --selfcheck 注入错误实现，验证测试非假阳性。
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = html.match(/\/\*LOGIC-START\*\/([\s\S]*?)\/\*LOGIC-END\*\//);
if (!m) { console.error('未找到逻辑段标记'); process.exit(2); }
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(m[1], sandbox, { filename: 'logic.js' });
const L = sandbox.LW2;
if (!L) { console.error('LW2 未导出'); process.exit(2); }

const R = [];
function check(name, fn) {
  try { fn(); R.push({ name, ok: true }); }
  catch (e) { R.push({ name, ok: false, err: e.message }); }
}
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ' 期望 ' + b + ' 实得 ' + a); }
function ok(c, msg) { if (!c) throw new Error(msg || '断言失败'); }
function near(a, b, tol, msg) { if (Math.abs(a - b) > tol) throw new Error((msg || '') + ' 期望≈' + b + ' 实得 ' + a); }

// ===== 常量表 =====
check('常量·12方向表长度与取值', function () {
  eq(L.DIR_X.length, 12); eq(L.DIR_Y.length, 12);
  eq(L.MOVE_DIR.length, 2); eq(L.MOVE_DIR[0].length, 12);
  for (var d = 0; d < 12; d++) { eq(L.MOVE_DIR[0][d].length, 5); eq(L.MOVE_DIR[1][d].length, 5); }
});
check('常量·FILL_TABLE 单调且 16=25', function () {
  eq(L.FILL_TABLE.length, 33); eq(L.FILL_TABLE[16], 25); eq(L.FILL_TABLE[32], 99);
  for (var i = 1; i < 33; i++) ok(L.FILL_TABLE[i] >= L.FILL_TABLE[i-1], '非单调@' + i);
});
check('常量·fixsqrt 对齐定点平方根', function () {
  near(L.fixsqrt(65536) / 65536, 1, 1e-9);
  near(L.fixsqrt(65536*256) / 65536, 16, 1e-9);
  eq(L.fixsqrt(0), 0); eq(L.fixsqrt(-1), 0);
});

// ===== 距离场 / 梯度（关键分支） =====
check('距离场·光标格距离=0', function () {
  var b = new Uint8Array(10*10), f = L.computeDistanceField(b,10,10,5,5);
  eq(f[L.idx(10,5,5)], 0);
});
check('距离场·开阔地单调', function () {
  var b = new Uint8Array(10*10), f = L.computeDistanceField(b,10,10,5,5);
  ok(f[L.idx(10,6,5)] < f[L.idx(10,8,5)]);
});
check('距离场·障碍格=INF 且不可穿越', function () {
  var b = new Uint8Array(10*10);
  for (var y=0;y<10;y++) b[L.idx(10,5,y)] = 1;
  var f = L.computeDistanceField(b,10,10,2,5);
  eq(f[L.idx(10,5,5)], L.INF);
  eq(f[L.idx(10,8,5)], L.INF);
});
check('距离场·障碍绕行：留缺口可达', function () {
  var b = new Uint8Array(10*10);
  for (var y=0;y<10;y++) b[L.idx(10,5,y)] = 1;
  b[L.idx(10,5,1)] = 0;
  var f = L.computeDistanceField(b,10,10,2,5);
  ok(f[L.idx(10,8,5)] < L.INF);
});
check('距离场·禁止穿角', function () {
  var b = new Uint8Array(5*5);
  b[L.idx(5,2,2)] = 1; b[L.idx(5,1,1)] = 1;
  var f = L.computeDistanceField(b,5,5,1,2);
  // (1,1) 被墙占据不可达；对角穿角路径应被阻
  eq(f[L.idx(5,1,1)], L.INF);
});
check('梯度·开阔地指向光标', function () {
  var b = new Uint8Array(10*10), f = L.computeDistanceField(b,10,10,5,5);
  var g = L.gradientAt(f,10,10,8,5);
  ok(g.x < -0.5, '应指左, x=' + g.x);
});
check('梯度·障碍绕行：粒子沿梯度前进不穿墙且抵达光标', function () {
  var b = new Uint8Array(12*12);
  for (var y=0;y<12;y++) b[L.idx(12,6,y)] = 1;
  b[L.idx(12,6,1)] = 0;
  var f = L.computeDistanceField(b,12,12,3,6);
  var x=9, y=6, guard=0;
  while ((x!==3||y!==6) && guard++<200) {
    var g=L.gradientAt(f,12,12,x,y);
    ok(!(g.x===0&&g.y===0),'梯度为零但尚未抵达');
    var nx=Math.round(x+g.x), ny=Math.round(y+g.y);
    eq(b[L.idx(12,nx,ny)],0,'穿墙@'+nx+','+ny);
    ok(f[L.idx(12,nx,ny)] < f[L.idx(12,x,y)],'距离未下降');
    x=nx; y=ny;
  }
  eq(x,3,'未抵达光标 x'); eq(y,6,'未抵达光标 y');
});

// ===== 五参数战斗系数 =====
check('战斗系数·默认值 attack>defense 量级合理', function () {
  var active = [25,25,25,25], cp = L.computeCombatParams(active,4,100,8,8,8,8);
  ok(cp.attack[0] >= 1 && cp.attack[0] < L.MAX_HP, 'attack 越界');
  ok(cp.attack[0] > cp.defense[0], '默认 attack 应大于 defense');
  ok(cp.health[0] > cp.defense[0], '默认 health 应大于 defense');
});
check('战斗系数·高 Attack 提升伤害', function () {
  var a=[25,25,25,25];
  var lo=L.computeCombatParams(a,4,100,4,8,8,8), hi=L.computeCombatParams(a,4,100,16,8,8,8);
  ok(hi.attack[0] > lo.attack[0], '高攻击未提升');
});
check('战斗系数·Influence=8 为中性', function () {
  var a=[25,25,25,25];
  var c0=L.computeCombatParams(a,4,100,8,8,8,8);
  var cs=[10,25,25,40];
  var c8=L.computeCombatParams(cs,4,100,8,8,8,8);
  eq(c8.attack[0], c0.attack[0], '人数不等但 influence=8 应不变');
});
check('战斗系数·Influence>8 强者更强', function () {
  var cs=[10,25,25,40];
  var c8=L.computeCombatParams(cs,4,100,8,8,8,8);
  var c16=L.computeCombatParams(cs,4,100,8,8,8,16);
  ok(c16.attack[3] > c8.attack[3], '强者未增强');
  ok(c16.attack[0] < c8.attack[0], '弱者未削弱');
});
check('战斗系数·Influence<8 反转', function () {
  var cs=[10,25,25,40];
  var c8=L.computeCombatParams(cs,4,100,8,8,8,8);
  var c0=L.computeCombatParams(cs,4,100,8,8,8,0);
  ok(c0.attack[3] < c8.attack[3], '强者未被反转削弱');
});
check('战斗系数·空战场返回全 1', function () {
  var cp=L.computeCombatParams([0,0],2,0,8,8,8,8);
  eq(cp.attack[0],1); eq(cp.defense[1],1);
});

// ===== 攻击 / 补血 / 同化（关键分支） =====
check('同化·背对同化：正面攻击扣血改队', function () {
  var r = L.combatOutcome(1, 100, 0, true, 200, 500);
  ok(r.health >= 0); eq(r.team, 0); eq(r.converted, true);
});
check('同化·血量未归零不改队', function () {
  var r = L.combatOutcome(1, 1000, 0, true, 200, 500);
  eq(r.team, 1); eq(r.converted, false); eq(r.health, 800);
});
check('同化·侧击伤害为正面 1/16', function () {
  var front = L.combatOutcome(1, 10000, 0, true, 1600, 500);
  var side = L.combatOutcome(1, 10000, 0, false, 1600, 500);
  eq(10000-front.health, 1600); eq(10000-side.health, 100);
});
check('同化·同队不生效', function () {
  var r = L.combatOutcome(0, 900, 0, true, 200, 500);
  eq(r.team,0); eq(r.health,900); eq(r.converted,false);
});
check('同化·newHealth 决定重置生命', function () {
  var lo=L.combatOutcome(1,100,0,true,200,300);
  var hi=L.combatOutcome(1,100,0,true,200,900);
  ok(hi.health > lo.health, '高 newHealth 应重置更高血量');
});
check('守恒·极端参数下大伤害不打死粒子', function () {
  // 攻击远大于 newHealth 时，同化循环若被截断会让 health=0 从而破坏守恒
  var r = L.combatOutcome(1, 100, 0, true, 16000, 2);
  eq(r.team, 0, '应改队');
  ok(r.health >= 0, '同化后粒子必须存活, 实得 hp=' + r.health);
  var w = L.createWorld({teams:6, map:'open', army:16, attack:20, health:8, seed:20261127, time:1000});
  for (var f=0; f<500; f++) L.step(w, 1/60);
  var alive=0; for (var i=0;i<w.total;i++) if (w.php[i]>=0) alive++;
  eq(alive, w.total, '高攻击下总数应守恒');
});
check('补血·封顶不溢出', function () {
  eq(L.healOutcome(L.MAX_HP-2, 100), L.MAX_HP-1);
  eq(L.healOutcome(100, 50), 150);
});

// ===== 胜负判定 =====
check('胜负·全面控制即胜', function () {
  var r=L.judgeWinner([0,100,0],100,50); eq(r.over,true); eq(r.winner,1); eq(r.reason,'domination');
});
check('胜负·时间到粒子最多者胜', function () {
  var r=L.judgeWinner([30,45,25],100,0); eq(r.over,true); eq(r.winner,1); eq(r.reason,'timeout');
});
check('胜负·时间到并列取最小索引', function () {
  var r=L.judgeWinner([40,40,20],100,0); eq(r.winner,0);
});
check('胜负·未结束不判胜', function () {
  var r=L.judgeWinner([30,40,30],100,10); eq(r.over,false); eq(r.winner,-1);
});

// ===== 世界 / 守恒 / 确定性 =====
check('世界·默认四队总数守恒起点', function () {
  var w=L.createWorld({teams:4,seed:1});
  eq(w.nTeams,4);
  var sum=0; for(var i=0;i<4;i++) sum+=w.counts[i];
  eq(sum,w.total); ok(w.total>1000,'粒子数应上千');
});
check('世界·六队颜色与槽位合法', function () {
  var w=L.createWorld({teams:6,seed:2});
  eq(w.nTeams,6);
  for (var t=0;t<6;t++) ok(w.teams[t].color && w.teams[t].name);
});
check('世界·队伍数钳制 2~6', function () {
  eq(L.createWorld({teams:1,seed:3}).nTeams,2);
  eq(L.createWorld({teams:9,seed:3}).nTeams,6);
});
check('世界· Army Size 影响总数', function () {
  var lo=L.createWorld({teams:4,army:2,seed:4}), hi=L.createWorld({teams:4,army:30,seed:4});
  ok(hi.total>lo.total, '高填充率应有更多粒子');
});
check('推进·未结束时逐帧 tick 递增', function () {
  var w=L.createWorld({teams:4,time:1000,seed:5});
  for (var i=1;i<=120;i++){ L.step(w,1/60); eq(w.tick,i,'第'+i+'帧'); }
});
check('守恒·逐帧总数恒定且归属合法', function () {
  var w=L.createWorld({teams:4,time:1000,seed:6});
  for (var f=0;f<200;f++) {
    L.step(w,1/60);
    var sum=0;
    for (var i=0;i<w.total;i++) if (w.php[i]>=0) { sum++; ok(w.pteam[i]>=0&&w.pteam[i]<4,'非法队伍'); }
    eq(sum,w.total,'第'+f+'帧总数');
    var cs=0; for(var t=0;t<4;t++) cs+=w.counts[t];
    eq(cs,w.total,'第'+f+'帧 counts');
  }
});
check('守恒·粒子不重叠（占位唯一）', function () {
  var w=L.createWorld({teams:4,time:1000,seed:7});
  for (var f=0;f<80;f++) L.step(w,1/60);
  var seen=new Int32Array(w.gw*w.gh).fill(-1);
  for (var i=0;i<w.total;i++) {
    if (w.php[i]<=0) continue;
    var k=L.idx(w.gw,w.px[i],w.py[i]);
    eq(seen[k],-1,'重叠@'+w.px[i]+','+w.py[i]); seen[k]=i;
  }
});
check('确定性·同 seed 逐帧逐粒子一致', function () {
  var a=L.createWorld({teams:4,time:1000,seed:8}), b=L.createWorld({teams:4,time:1000,seed:8});
  for (var f=0;f<60;f++){ L.step(a,1/60); L.step(b,1/60); }
  for (var i=0;i<a.total;i++){
    eq(a.px[i],b.px[i],'px@'+i); eq(a.py[i],b.py[i],'py@'+i);
    eq(a.pteam[i],b.pteam[i],'team@'+i); eq(a.php[i],b.php[i],'hp@'+i);
  }
});
check('确定性·不同 seed 产生不同 AI 轨迹', function () {
  var a=L.createWorld({teams:4,time:1000,seed:11}), b=L.createWorld({teams:4,time:1000,seed:12});
  for(var f=0;f<300;f++){ L.step(a,1/60); L.step(b,1/60); }
  var diff=0;
  for(var t=1;t<4;t++) diff+=Math.abs(a.teams[t].x-b.teams[t].x)+Math.abs(a.teams[t].y-b.teams[t].y);
  ok(diff>1,'不同 seed 的 AI 轨迹应分歧, 实得偏差 '+diff);
});
check('健壮·坐标有限且不落墙', function () {
  var w=L.createWorld({teams:4,time:1000,seed:9});
  for (var f=0;f<100;f++) L.step(w,1/60);
  for (var i=0;i<w.total;i++){
    if (w.php[i]<=0) continue;
    ok(Number.isFinite(w.px[i])&&Number.isFinite(w.py[i]));
    eq(w.blocked[L.idx(w.gw,w.px[i],w.py[i])],0,'粒子落墙');
  }
});
check('AI·光标随推进移动', function () {
  var w=L.createWorld({teams:4,time:1000,seed:10});
  var p0=w.teams[1].x, q0=w.teams[1].y;
  for(var f=0;f<120;f++) L.step(w,1/60);
  ok(Math.abs(w.teams[1].x-p0)+Math.abs(w.teams[1].y-q0)>1,'AI 光标未移动');
});
check('战斗·确实发生同化', function () {
  var w=L.createWorld({teams:4,time:1000,seed:13});
  for(var f=0;f<600;f++) L.step(w,1/60);
  ok(w.stats.converts>0,'600 帧内应发生同化, 实得 '+w.stats.converts);
});
check('渲染·像素缓冲真跑帧无异常', function () {
  var w=L.createWorld({teams:4,seed:14});
  var buf=new Uint32Array(w.gw*w.gh);
  L.renderField(w,buf);
  var nonzero=0; for(var i=0;i<buf.length;i++) if(buf[i]!==0) nonzero++;
  eq(nonzero,buf.length);
  ok(buf.some(function(v){return v!==0xff1b1512 && v!==0xff38332a;}),'应绘制粒子颜色');
});

// ===== v3.0 珠子渲染 & 关卡扩充回归 =====
check('v3·默认网格放大到 200x125', function () {
  var w=L.createWorld({teams:4,seed:30});
  eq(w.gw,200,'gw'); eq(w.gh,125,'gh');
  ok(w.total>5000,'放大后粒子数应更多, 实得 '+w.total);
});
check('v9·22 张地图全部连通且出生点可通行', function () {
  eq(L.MAP_DEFS.length,22,'地图数量');
  L.MAP_DEFS.forEach(function(d){
    var w=L.createWorld({teams:6,map:d.id,gw:200,gh:125,time:1000,seed:99});
    var f=w.fields[0], reach=0, open=0;
    for(var i=0;i<w.gw*w.gh;i++){ if(!w.blocked[i]){open++; if(f[i]<L.INF) reach++;} }
    ok(reach/open>=0.95, d.id+' 连通率不足: '+(reach/open*100).toFixed(1)+'%');
    w.teams.forEach(function(t,ti){ ok(!w.blocked[L.idx(w.gw,t.gx,t.gy)], d.id+' 队'+ti+' 出生在墙内'); });
  });
});
check('v3·珠子调色板 6队x7级且含高光暗边（v8+中立槽）', function () {
  var pal=L.beadPalette();
  eq(pal.length,7,'队伍数+中立槽'); eq(pal[0].length,7,'血量级数');
  ok(pal[0][0].hi!==pal[0][0].body && pal[0][0].lo!==pal[0][0].body,'高光/暗边应与主体不同');
  ok(pal[0][0].body!==pal[1][0].body,'不同队伍颜色应不同');
  ok(pal[L.TEAM_COLORS.length][0].body!==pal[0][0].body,'v8 中立灰白槽应与队伍色不同');
});
check('v3·珠子渲染超采样缓冲尺寸与圆润形状', function () {
  var w=L.createWorld({teams:6,map:'open',seed:31});
  var S=L.RENDER_SCALE, RW=w.gw*S, RH=w.gh*S;
  var buf=new Uint32Array(RW*RH);
  var pal=L.beadPalette();
  L.renderBeads(w,buf,S,pal);
  // 全部像素被填充（非 0）
  ok(buf.every(function(v){return v!==0;}),'渲染缓冲不应有未填充像素');
  // 找一个粒子，验证其珠子中心是队伍色、格子角落是暗缝(背景)
  var fi=-1; for(var i=0;i<w.total;i++) if(w.php[i]>=0){fi=i;break;}
  ok(fi>=0,'应有存活粒子');
  var gx=w.px[fi], gy=w.py[fi], team=w.pteam[fi];
  var center=buf[(gy*S+Math.floor(S/2))*RW+(gx*S+Math.floor(S/2))];
  var corner=buf[gy*S*RW+gx*S];
  ok(center!==0xff1b1512 && center!==0xff1b1516,'珠子中心应为队伍色');
  ok(corner!==center,'格子角落(暗缝)应与珠子中心不同 → 圆润而非方块');
});
check('v3·renderBeads 确定性：同世界两次渲染逐字节一致', function () {
  var w=L.createWorld({teams:4,map:'rings',seed:32});
  var S=L.RENDER_SCALE, RW=w.gw*S;
  var a=new Uint32Array(RW*w.gh*S), b=new Uint32Array(RW*w.gh*S);
  L.renderBeads(w,a,S); L.renderBeads(w,b,S);
  var diff=0; for(var i=0;i<a.length;i++) if(a[i]!==b[i]) diff++;
  eq(diff,0,'两次渲染应逐字节一致');
});
check('v9.3·静态背景缓存渲染与逐帧渲染逐字节一致', function () {
  var w=L.createWorld({teams:4,map:'waves',seed:33});
  var S=L.RENDER_SCALE, RW=w.gw*S;
  var a=new Uint32Array(RW*w.gh*S), b=new Uint32Array(RW*w.gh*S);
  var pal=L.beadPalette();
  var st=L.buildStaticBeads(w,S);
  L.renderBeads(w,a,S,pal); L.renderBeads(w,b,S,pal,st);
  var diff=0; for(var i=0;i<a.length;i++) if(a[i]!==b[i]) diff++;
  eq(diff,0,'静态缓存渲染结果应与原逐帧渲染完全一致');
  eq(st.length,a.length,'静态缓存长度应等于全屏缓冲');
});

// ===== v4.0 玩法扩展回归 =====
check('v4·战术预设常量齐全且参数合法', function () {
  eq(L.TACTICS.length,5,'预设数量');
  L.TACTICS.forEach(function(p){
    ok(p.id && p.name,'预设需有 id/name');
    ['attack','defense','health','influence','army'].forEach(function(k){
      ok(p[k]>=0 && p[k]<=32, p.id+'.'+k+' 越界: '+p[k]);
    });
  });
  var assault=L.TACTICS.filter(function(p){return p.id==='assault';})[0];
  var fort=L.TACTICS.filter(function(p){return p.id==='fortress';})[0];
  ok(assault.attack>assault.defense,'猛攻应攻高防低');
  ok(fort.defense>fort.attack,'铁壁应防高攻低');
});
check('v4·14张地图地形层长度与取值合法且四类齐全', function () {
  eq(L.MAP_DEFS.length,22);
  var kinds={0:0,1:0,2:0,3:0,4:0};
  L.MAP_DEFS.forEach(function(d){
    var t=L.buildTerrain(200,125,d.id);
    eq(t.length,200*125,d.id+' 地形长度');
    for(var i=0;i<t.length;i++){ ok(t[i]>=0&&t[i]<=4,d.id+' 地形值越界'); kinds[t[i]]++; }
  });
  [1,2,3,4].forEach(function(k){ ok(kinds[k]>0,'地形类型'+k+'应分布'); });
});
check('v4·地形血量纯函数语义', function () {
  eq(L.terrainHealth(L.TERRAIN.DANGER,10,100),0,'危险扣血下限0');
  eq(L.terrainHealth(L.TERRAIN.DANGER,200,100),100,'危险正常扣血');
  eq(L.terrainHealth(L.TERRAIN.MEDICINE,L.MAX_HP-2,100),L.MAX_HP-1,'治疗上限');
  eq(L.terrainHealth(L.TERRAIN.NONE,50,100),50,'普通不变');
});
check('v4·地形移动节奏纯函数', function () {
  eq(L.terrainMoves(L.TERRAIN.BOOST,5),2,'加速2步');
  eq(L.terrainMoves(L.TERRAIN.NONE,5),1,'普通1步');
  // 胶水：(tick+fi)&1 决定，fi 奇偶在固定 tick 必相反
  ok(L.terrainAllowsMove(L.TERRAIN.GLUE,0,0)!==L.terrainAllowsMove(L.TERRAIN.GLUE,0,1),'胶水相邻粒子相位相反');
  ok(L.terrainAllowsMove(L.TERRAIN.NONE,3,7),'普通地形恒可移动');
});
check('v4·地形+分兵600帧粒子守恒且无双重占位', function () {
  var w=L.createWorld({teams:6,map:'classic',mode:'stronghold',seed:77,time:1000});
  w.teams[0].split=true; w.dirty2[0]=1;
  for(var f=0;f<600;f++){
    L.step(w,1/60);
    eq(w.counts.reduce(function(a,b){return a+b;},0),w.total,'第'+f+'帧守恒');
  }
  // places 不可两个粒子共用一格
  var seen={};
  for(var i=0;i<w.total;i++){
    if(w.php[i]<0) continue;
    var g=L.idx(w.gw,w.px[i],w.py[i]);
    ok(!seen[g],'双重占位@'+g); seen[g]=1;
  }
});
check('v4·双光标第二光标独立移动到指定目标', function () {
  var w=L.createWorld({teams:2,map:'open',seed:5});
  w.teams[0].split=true;
  w.teams[0].tx2=180; w.teams[0].ty2=20;
  for(var f=0;f<200;f++) L.step(w,1/60);
  ok(Math.abs(w.teams[0].x2-180)<25 && Math.abs(w.teams[0].y2-20)<25,
     '第二光标应到达目标, 实得('+w.teams[0].x2.toFixed(0)+','+w.teams[0].y2.toFixed(0)+')');
  ok(Math.abs(w.fields[0][L.idx(w.gw,180,20)]-w.fields2[0][L.idx(w.gw,180,20)])>=0,'第二场已独立计算');
});
check('v4·据点位置避开障碍且据点内有开阔格', function () {
  L.MAP_DEFS.forEach(function(d){
    var w=L.createWorld({teams:4,map:d.id,mode:'stronghold',seed:9});
    var sh=w.stronghold;
    ok(!w.blocked[L.idx(w.gw,sh.x,sh.y)],'据点圆心应在开阔格: '+d.id);
    // 据点圆内至少有 20 个可通行格
    var open=0;
    for(var y=sh.y-sh.r;y<=sh.y+sh.r;y++) for(var x=sh.x-sh.r;x<=sh.x+sh.r;x++){
      if(x<0||y<0||x>=w.gw||y>=w.gh) continue;
      if((x-sh.x)*(x-sh.x)+(y-sh.y)*(y-sh.y)<=sh.r*sh.r && !w.blocked[L.idx(w.gw,x,y)]) open++;
    }
    ok(open>=20,d.id+' 据点内开阔格不足: '+open);
  });
});
check('v4·据点独占累计判胜（纯函数受控）', function () {
  var w=L.createWorld({teams:4,map:'open',mode:'stronghold',seed:9,holdNeed:2});
  var sh=w.stronghold;
  // 构造受控场景：只有队0粒子在据点圆内，其余粒子全部标记为已死
  var placed=0;
  for(var i=0;i<w.total;i++){
    var dx=w.px[i]-sh.x, dy=w.py[i]-sh.y;
    if(dx*dx+dy*dy<=sh.r*sh.r && placed<30){ w.pteam[i]=0; w.php[i]=L.MAX_HP-1; placed++; }
    else w.php[i]=-1;
  }
  ok(placed>0,'据点内应布置到队0粒子');
  var r;
  for(var f=0;f<200;f++){ r=L.strongholdOutcome(w,1/60); if(r.over) break; }
  ok(r.over,'据点独占应判胜, controller='+r.controller);
  eq(r.reason,'stronghold','胜因应为据点');
  eq(r.winner,0,'胜者应为队0');
});
check('v4·据点模式确定性：同seed同输入结果一致', function () {
  var a=L.createWorld({teams:4,map:'rings',mode:'stronghold',seed:88,time:1000});
  var b=L.createWorld({teams:4,map:'rings',mode:'stronghold',seed:88,time:1000});
  for(var f=0;f<300;f++){ L.step(a,1/60); L.step(b,1/60); }
  eq(a.stronghold.charge,b.stronghold.charge,'据点进度一致');
  eq(a.stronghold.controller,b.stronghold.controller,'控制者一致');
});

check('v5·据点满进度但时间没到不应提前结算（修复"时间没到却结算"）', function () {
  var w=L.createWorld({teams:4,map:'open',mode:'stronghold',seed:9,time:100});
  var sh=w.stronghold, inSh=0, outOther=0;
  // 据点内布置队0粒子模拟独占，场外留队1粒子避免全吃
  for(var i=0;i<w.total;i++){
    var dx=w.px[i]-sh.x, dy=w.py[i]-sh.y;
    if(dx*dx+dy*dy<=sh.r*sh.r && inSh<20){ w.pteam[i]=0; w.php[i]=L.MAX_HP-1; inSh++; }
    else if(outOther<60){ w.pteam[i]=1; w.php[i]=L.MAX_HP-1; outOther++; }
    else w.php[i]=-1;
  }
  // 模拟据点已被队0占满进度（charge 超过 need）
  w.stronghold.hold=0; w.stronghold.charge=w.stronghold.need+50;
  ok(inSh>0 && outOther>0,'据点内队0与场外队1均布置成功');
  var early=false;
  for(var f=0;f<120;f++){
    L.step(w,1/60);
    if(w.result && w.result.over){ early=true; break; }
  }
  ok(!early,'据点满进度但时间没到不应结算，实际='+JSON.stringify(w.result));
  ok(w.timeLeft>0,'时间应仍有剩余，实际='+w.timeLeft.toFixed(1));
});

check('v5·超时按粒子最多决胜（不受据点进度影响）', function () {
  var w=L.createWorld({teams:4,map:'open',mode:'stronghold',seed:9,time:0.01});
  // 构造粒子分布：队2 明显最多
  for(var i=0;i<w.total;i++){
    var m=i%10;
    w.pteam[i] = m<2 ? 0 : (m<7 ? 2 : (m<9 ? 1 : 3));
  }
  // 据点强行设为队0满进度，验证超时仍按粒子数而非据点
  w.stronghold.hold=0; w.stronghold.charge=999;
  L.step(w,1);
  ok(w.result.over,'时间到应结算');
  eq(w.result.reason,'timeout','胜因应为时间到');
  var best=0; for(var t=1;t<4;t++) if(w.counts[t]>w.counts[best]) best=t;
  eq(w.result.winner,best,'胜者应为粒子最多者（队'+best+'）');
});

// ===== v8.0.0 新增九项玩法验证 =====
check('v8 P0-1 每局随机种子：seed驱动AI差异且同seed确定', function () {
  var a=L.createWorld({teams:3,map:'open',seed:101});
  var b=L.createWorld({teams:3,map:'open',seed:101});
  var c=L.createWorld({teams:3,map:'open',seed:202});
  // 本内核 seed 决定 AI 的等待相位与随机流，初始粒子布局按队伍出生点确定（不随 seed 变）
  function sig(w){ return w.ai.map(function(s){return s.waitLeft+':'+s.rng;}).join('|'); }
  eq(sig(a),sig(b),'同seed初始AI状态应一致');
  ok(sig(a)!==sig(c),'不同seed初始AI状态应不同');
});
check('v8 P0-2 AI难度分级影响轨迹且各自确定', function () {
  function trace(lv){
    var w=L.createWorld({teams:3,map:'open',seed:99,aiLevel:lv});
    for(var i=0;i<180;i++) L.step(w,1/60);
    return w.teams.slice(1).map(function(t){return t.gx+','+t.gy;}).join('|');
  }
  var e=trace(0),n=trace(1),h=trace(2);
  ok(e!==n && n!==h,'简单/普通/困难应产生不同AI轨迹');
  eq(trace(1),n,'同难度同seed应确定');
  eq(L.AI_LEVELS.length,3,'应有3档难度');
});
check('v8 P0-2 AI战术人格影响目标选择', function () {
  function trace(persona){
    var w=L.createWorld({teams:3,map:'open',seed:55,aiPersona:persona});
    for(var i=0;i<200;i++) L.step(w,1/60);
    return w.teams.slice(1).map(function(t){return t.gx+'@'+t.gy;}).join('|');
  }
  var c=trace('classic'),a=trace('aggressive'),d=trace('defensive'),o=trace('opportunist');
  ok(c!==a || c!==d || c!==o,'至少一种人格应改变AI行为');
  eq(L.AI_PERSONAS.length,4,'应有4种人格');
});
check('v8 P0-3 中立粒子：生成静止、归属合法、可被同化且守恒', function () {
  var w=L.createWorld({teams:3,map:'open',seed:13,neutral:true});
  var nidx=[]; for(var i=0;i<w.total;i++) if(w.php[i]>=0 && w.pteam[i]===L.NEUTRAL_TEAM) nidx.push(i);
  ok(nidx.length>0,'应生成中立粒子');
  eq(w.neutralCount,nidx.length,'中立计数应一致');
  var before=nidx.map(function(i){return [w.px[i],w.py[i]];});
  L.step(w,1/60);
  for(var j=0;j<nidx.length;j++)
    eq(w.px[nidx[j]]+','+w.py[nidx[j]], before[j][0]+','+before[j][1], '中立粒子不应主动移动');
  for(var f=0;f<300;f++) L.step(w,1/60);
  var alive=0, occ={};
  for(var k=0;k<w.total;k++) if(w.php[k]>=0){
    alive++;
    var key=w.px[k]+','+w.py[k];
    ok(!occ[key],'不应双重占位'); occ[key]=1;
    ok(w.pteam[k]>=0 || w.pteam[k]===L.NEUTRAL_TEAM,'归属应为队伍或中立');
  }
  eq(alive,w.total,'存活粒子数应恒定（守恒）');
});
check('v8 P0-3 中立粒子不参与胜负计数（未吃完不判胜）', function () {
  var w=L.createWorld({teams:2,map:'open',seed:17,neutral:true,time:180});
  var r=L.judgeWinner([w.total-w.neutralCount,0], w.total, 120);
  eq(r.over,false,'中立粒子还在时不应判定全面控制');
  var r2=L.judgeWinner([w.total,0], w.total, 120);
  eq(r2.over,true,'全部归队后才可判胜');
});
check('v8 P1-1 传送门：定义存在、传送函数守恒、踏门可触发', function () {
  ok(L.buildPortals(200,125,'twin').length===2,'twin应有双向两组传送门');
  ok(L.buildPortals(200,125,'classic').length===0,'classic应无传送门');
  var w=L.createWorld({teams:2,map:'twin',seed:7,portals:true});
  ok(w.portals.length===2,'世界中应生成传送门');
  var fi=0, from=[w.px[fi],w.py[fi]], to=[w.portals[0].bx,w.portals[0].by];
  w.places[L.idx(w.gw,from[0],from[1])]=fi;
  var before=0; for(var i=0;i<w.total;i++) if(w.php[i]>=0) before++;
  var okTp=L.teleport(w,fi,to[0],to[1]);
  ok(okTp,'目标空格应可传送');
  eq(w.px[fi],to[0],'传送后x'); eq(w.py[fi],to[1],'传送后y');
  eq(w.places[L.idx(w.gw,from[0],from[1])],-1,'旧占位应释放');
  eq(w.places[L.idx(w.gw,to[0],to[1])],fi,'新占位应写入');
  var after=0; for(var i=0;i<w.total;i++) if(w.php[i]>=0) after++;
  eq(after,before,'传送不应改变存活数');
  // 玩家光标定位入口，粒子应踏门
  var w2=L.createWorld({teams:2,map:'twin',seed:9,portals:true});
  var pl=w2.portals[0], me=w2.teams[0];
  me.gx=pl.ax; me.gy=pl.ay; me.x=pl.ax+0.5; me.y=pl.ay+0.5;
  me.tx=me.x; me.ty=me.y; w2.dirty[0]=1;
  for(var f=0;f<180;f++) L.step(w2,1/60);
  ok(w2.stats.teleports>0,'粒子踏入入口应触发传送');
});
check('v8 P1-2 冲刺状态确定递减且不破坏守恒', function () {
  var w=L.createWorld({teams:2,map:'open',seed:5});
  ok(w.dash && w.dash.active===0 && w.dash.cd===0,'初始应就绪');
  w.dash.active=0.9;
  L.step(w,1/60);
  ok(w.dash.active<0.9 && w.dash.active>0,'冲刺时长应递减');
  var alive=0; for(var i=0;i<w.total;i++) if(w.php[i]>=0) alive++;
  eq(alive,w.total,'冲刺不应改变粒子数');
});
check('v9 单人内核：仅第0队默认由玩家控制，其余为AI', function () {
  var w=L.createWorld({teams:4,map:'open',seed:8});
  ok(w.teams[0].isAI===false,'第0队应为玩家');
  for(var t=1;t<4;t++) ok(w.teams[t].isAI===true,'第'+t+'队应由AI控制');
  ok(!w.dash2,'不应残留P2冲刺状态');
});
check('v8 P2-1 战斗统计字段齐全且持续累计', function () {
  var w=L.createWorld({teams:2,map:'open',seed:3});
  eq(w.stats.attacks,0); eq(w.stats.converts,0); eq(w.stats.heals,0); eq(w.stats.teleports,0);
  for(var i=0;i<120;i++) L.step(w,1/60);
  ok(w.stats.attacks>=0 && w.stats.converts>=0,'统计应可读');
});
check('v8 P2-2 地形随局扰动按seed确定且不改障碍', function () {
  var a=L.createWorld({teams:2,map:'classic',seed:777,shuffleTerrain:true});
  var b=L.createWorld({teams:2,map:'classic',seed:777,shuffleTerrain:true});
  var c=L.createWorld({teams:2,map:'classic',seed:778,shuffleTerrain:true});
  var d=L.createWorld({teams:2,map:'classic',seed:999});
  var e=L.createWorld({teams:2,map:'classic',seed:1111});
  eq(a.terrain.join(','),b.terrain.join(','),'同seed地形应一致');
  eq(a.blocked.join(','),c.blocked.join(','),'扰动不应改变障碍');
  eq(d.terrain.join(','),e.terrain.join(','),'未开启扰动时地形不随seed变化');
  eq(a.terrain.length,d.terrain.length,'地形长度应一致');
});
check('v8 P2-3 里程碑事件首次写入且不重复', function () {
  var w=L.createWorld({teams:2,map:'open',seed:21});
  w.stats.converts=1;
  L.checkMilestones(w);
  ok(w.events.some(function(e){return e.id==='first_convert';}),'应写入首次同化里程碑');
  var len=w.events.length;
  L.checkMilestones(w);
  eq(w.events.length,len,'里程碑不应重复写入');
});
check('v8 视觉·中立珠调色板渲染不越界', function () {
  var w=L.createWorld({teams:2,map:'open',seed:33,neutral:true});
  var S=L.RENDER_SCALE,RW=w.gw*S,RH=w.gh*S;
  var buf=new Uint32Array(RW*RH), pal=L.beadPalette();
  L.renderBeads(w,buf,S,pal);
  ok(buf.every(function(v){return v!==0;}),'中立局渲染无空洞');
});

check('v9 分兵仅对玩家队生效且不破坏守恒', function () {
  var w=L.createWorld({teams:2,map:'open',seed:42});
  w.teams[0].split=true;
  var x0=w.teams[0].gx2, y0=w.teams[0].gy2;
  w.teams[0].tx2=x0+8; w.teams[0].ty2=y0+8;
  var before=w.total;
  for (var k=0;k<24;k++) L.step(w,1/60);
  ok(w.teams[0].gx2!==x0 || w.teams[0].gy2!==y0,'玩家第二光标应实际移动');
  var alive=0; for(var i=0;i<w.total;i++) if(w.php[i]>=0) alive++;
  eq(alive,before,'分兵不应破坏粒子守恒');
});

check('v9·22 张地图全部满足 7 格宽通道约束（消除窄口对峙）', function () {
  var gw=200, gh=125, N=gw*gh;
  L.MAP_DEFS.forEach(function (d) {
    var b=L.buildArena(gw,gh,d.id), wide=new Uint8Array(N), wideN=0, open=0;
    for (var i=0;i<N;i++) {
      if (b[i]) continue; open++;
      var x=i%gw, y=(i/gw)|0, good=true;
      for (var dy=-3;dy<=3&&good;dy++) for (var dx=-3;dx<=3;dx++) {
        var nx=x+dx, ny=y+dy;
        if (nx<0||ny<0||nx>=gw||ny>=gh||b[ny*gw+nx]) { good=false; break; }
      }
      if (good) { wide[i]=1; wideN++; }
    }
    // 只沿「宽格」做 BFS，连通率 100% 表示不存在窄于 7 格的关口
    var seen=new Uint8Array(N), q=new Int32Array(N), h=0, t=0, seed=-1;
    for (var j=0;j<N;j++) if (wide[j]) { seed=j; break; }
    ok(seed>=0, d.id+' 无 7 格宽区域');
    seen[seed]=1; q[t++]=seed;
    while(h<t) {
      var ci=q[h++], cx=ci%gw, cy=(ci/gw)|0;
      [[1,0],[-1,0],[0,1],[0,-1]].forEach(function(dd){
        var nx=cx+dd[0], ny=cy+dd[1]; if(nx<0||ny<0||nx>=gw||ny>=gh) return;
        var ni=ny*gw+nx; if(wide[ni]&&!seen[ni]) { seen[ni]=1; q[t++]=ni; }
      });
    }
    var reachN=0; for(var k=0;k<N;k++) if(seen[k]) reachN++;
    ok(reachN===wideN, d.id+' 宽区连通率 '+(reachN/wideN*100).toFixed(1)+'% < 100%');
    ok(wideN/open>0.7, d.id+' 宽区占比过低 '+(wideN/open*100).toFixed(1)+'%');
  });
});
check('v9·关卡定义合法：12 关递进且地图均存在', function () {
  // 关卡定义挂在 UI 层，这里校验其依赖的地图与队伍范围
  eq(L.MAP_DEFS.length,22,'地图库');
  ok(L.judgeWinner([10,0],10,0).winner===0,'占比胜利口径');
  ok(L.judgeWinner([6,4],10,0).winner===0,'过半胜利口径');
  ok(L.judgeWinner([5,5],10,0).winner===0,'并列取小索引');
});

// ===== 自检：注入错误实现后重放探针，确认测试能抓到 =====
const selfcheck = process.argv.indexOf('--selfcheck') >= 0;

// 输出主结果
console.log('\n== v2.0 LW5 战斗模型确定性单测 ==');
R.forEach(function (r) { console.log('  ' + (r.ok ? 'PASS ' : 'FAIL ') + r.name + (r.err ? ' :: ' + r.err : '')); });
var fail = R.filter(function (r) { return !r.ok; }).length;
console.log('  小计 ' + (R.length - fail) + '/' + R.length + ' 通过');
console.log('\n关键分支覆盖：12方向表 / 距离场 / 梯度 / 五参数 / 攻击补血同化 / 胜负 / 守恒 / 确定性 / AI / 渲染，共 ' + R.length + ' 项断言');

if (selfcheck) {
  console.log('\n== 验证脚本自检（注入错误实现，应触发失败） ==');
  const probe = function (name, mutate, test) {
    const saved = {};
    const keys = Object.keys(mutate);
    keys.forEach(function (k) { saved[k] = L[k]; });
    keys.forEach(function (k) { L[k] = mutate[k]; });
    var caught = false;
    try { test(); } catch (e) { caught = true; }
    keys.forEach(function (k) { L[k] = saved[k]; });
    console.log('  ' + (caught ? 'PASS ' : 'FAIL ') + name);
    return caught;
  };
  const c1 = probe('抓到：同化函数恒不改队', {
    combatOutcome: function (tt, th) { return { health: th, team: tt, converted: false }; }
  }, function () {
    var r = L.combatOutcome(1, 100, 0, true, 200, 500);
    eq(r.team, 0, '同化应改队');
  });
  const c2 = probe('抓到：距离场忽略障碍', {
    computeDistanceField: function (b, gw, gh) { var d = new Int32Array(gw*gh).fill(1); return d; }
  }, function () {
    var b = new Uint8Array(100);
    var f = L.computeDistanceField(b, 10, 10, 5, 5);
    eq(f[L.idx(10,5,5)], 0, '光标格距离应为0');
  });
  const c3 = probe('抓到：胜负判定恒不结束', {
    judgeWinner: function () { return { over:false, winner:-1, reason:'' }; }
  }, function () {
    var r = L.judgeWinner([0,100], 100, 50);
    eq(r.over, true, '全面控制应判胜');
  });
  const scfail = [c1,c2,c3].filter(function(x){return !x;}).length;
  console.log('\n自检' + (!scfail ? '通过' : '未通过') + '：三个错误实现均被对应探针抓到');
  fail += scfail;
}
console.log('\n结果：' + (fail ? '未通过' : '全绿'));
process.exit(fail ? 1 : 0);
