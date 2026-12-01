// 由 index.html LOGIC 段自动提取，前端内核同源；仅追加 moveCursorToward 导出供联机服务端驱动玩家光标。
'use strict';

(function (global) {
  'use strict';
  var INF = 1000000000;
  var MAX_HP = 16384;
  var DIR_X = [0,1,1,1,1,0,0,-1,-1,-1,-1,0];
  var DIR_Y = [-1,-1,0,0,1,1,1,1,0,0,-1,-1];
  var MOVE_DIR = [
    [[0,1,10,2,9],[1,2,0,4,10],[2,1,4,0,5],[3,4,1,5,0],[4,5,3,7,1],[5,4,7,3,8],
     [6,7,4,8,3],[7,8,6,10,4],[8,7,10,6,11],[9,10,7,11,5],[10,11,9,1,7],[11,10,1,9,2]],
    [[0,1,10,2,9],[1,0,2,10,4],[2,1,4,0,5],[3,4,1,5,0],[4,3,5,1,7],[5,4,7,3,8],
     [6,7,4,8,3],[7,6,8,4,10],[8,7,10,6,11],[9,10,7,11,5],[10,9,11,7,1],[11,10,1,9,2]]
  ];
  var NEI8 = [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]];
  var FILL_TABLE = [1,2,3,4,5,6,8,9,10,12,14,16,18,20,22,24,25,27,29,31,33,36,40,45,50,55,60,65,70,75,80,90,99];
  var TEAM_COLORS = ['#E8A33D','#E35D4F','#35B0A3','#EDE3C8','#8FA84B','#C9758F'];
  var TEAM_NAMES  = ['琥珀','赤陶','青碧','素白','苔绿','绛粉'];
  var DEFAULT = { attack:8, defense:8, health:8, influence:8, army:16, time:180 };
  // v4：地形区（对齐 GNU LW6 map rules 的 boost/glue/danger/medicine 概念）。
  // 地形只改「移动节奏」与「血量」，不改队伍归属规则，粒子总数恒定。
  var TERRAIN = { NONE:0, BOOST:1, DANGER:2, GLUE:3, MEDICINE:4 };
  var TERRAIN_NAMES = ['', '加速带', '危险区', '胶水区', '治疗区'];
  // ===== v8.0.0 新增常量 =====
  var NEUTRAL_TEAM = -1; // 中立粒子归属：静止的争夺目标，可被任意队吞并；不参与胜负计数
  // P0-2 AI 难度分级：采样数、候选数、思考等待、移动速度倍率
  var AI_LEVELS = [
    { id:'easy',   name:'简单', sample:6,  pick:5, waitBase:70, waitVar:120, speed:0.72 },
    { id:'normal', name:'普通', sample:20, pick:5, waitBase:40, waitVar:80,  speed:1.00 },
    { id:'hard',   name:'困难', sample:36, pick:3, waitBase:16, waitVar:36,  speed:1.38 }
  ];
  // P0-2 战术人格：classic 原版 / aggressive 猛攻 / defensive 固守 / opportunist 猎弱
  var AI_PERSONAS = [
    { id:'classic',     name:'经典', desc:'优先吞并最近目标，行为均衡' },
    { id:'aggressive',  name:'猛攻', desc:'锁定最近敌军，几乎不停顿' },
    { id:'defensive',   name:'固守', desc:'优先清剿闯入己方半场的敌人' },
    { id:'opportunist', name:'猎弱', desc:'优先攻击血量最低的目标' }
  ];
  // P1-1 传送门定义（比例坐标 [入口x,入口y,出口x,出口y]，仅部分地图拥有）
  var PORTAL_DEFS = {
    twin:[[0.28,0.16,0.72,0.84],[0.72,0.16,0.28,0.84]],
    maze:[[0.12,0.50,0.88,0.50]],
    spiral:[[0.16,0.50,0.84,0.50]],
    flower:[[0.50,0.14,0.50,0.86]]
  };
  // v4：战术预设（对齐 GNU LW6 team profile，五个参数映射到本作 0~32 档）
  var TACTICS = [
    { id:'balanced', name:'均衡', attack:8, defense:8, health:8, influence:8, army:16 },
    { id:'assault', name:'猛攻', attack:22, defense:4, health:10, influence:8, army:14 },
    { id:'fortress', name:'铁壁', attack:5, defense:22, health:18, influence:8, army:18 },
    { id:'swarm', name:'人海', attack:8, defense:6, health:6, influence:14, army:26 },
    { id:'blitz', name:'闪击', attack:14, defense:8, health:6, influence:11, army:10 }
  ];

  function idx(gw, x, y) { return y * gw + x; }
  function inB(gw, gh, x, y) { return x >= 0 && y >= 0 && x < gw && y < gh; }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function makeRng(seed) { var s = seed >>> 0; return function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
  function fixsqrt(x) { return x <= 0 ? 0 : Math.floor(Math.sqrt(x / 65536) * 65536); }

  // 纯函数：五参数战斗系数（对齐 LW5 fighter.c）
  function computeCombatParams(active, playing, totalArmy, atkCfg, defCfg, hpCfg, influence) {
    var n = active.length;
    var attack = new Int32Array(n).fill(1), defense = new Int32Array(n).fill(1), health = new Int32Array(n).fill(1);
    if (totalArmy <= 0 || playing <= 0) return { attack: attack, defense: defense, health: health };
    for (var i = 0; i < n; i++) {
      var coef = active[i] * playing - totalArmy;
      coef *= 256; coef /= totalArmy;
      if (coef > 256) coef = 256;
      coef *= (influence - 8) * (influence - 8); coef /= 64;
      if (influence < 8) coef = -coef;
      if (coef < 0) coef /= 2;
      coef += 256;
      var p = clamp(atkCfg, 0, 31), q = clamp(defCfg, 0, 31), r = clamp(hpCfg, 0, 31);
      attack[i] = clamp(Math.floor(coef * fixsqrt(fixsqrt(Math.pow(2, p))) / (256 * 8)), 1, MAX_HP - 1);
      defense[i] = clamp(Math.floor(coef * fixsqrt(fixsqrt(Math.pow(2, q))) / (256 * 256)), 1, MAX_HP - 1);
      health[i] = clamp(Math.floor(coef * fixsqrt(fixsqrt(Math.pow(2, r))) / (256 * 4)), 1, MAX_HP - 1);
    }
    return { attack: attack, defense: defense, health: health };
  }
  // 纯函数：一次攻击结果 {health,team,converted}
  function combatOutcome(targetTeam, targetHealth, attackerTeam, isFront, attackPower, newHealth) {
    if (targetTeam === attackerTeam) return { health: targetHealth, team: targetTeam, converted: false };
    var dmg = isFront ? attackPower : Math.max(1, attackPower >> 4);
    var hp = targetHealth - dmg, team = targetTeam;
    if (hp < 0) {
      // LW5 语义：反复加 newHealth 直到非负（改队即在此发生）。
      // 用取模一次算出，避免极端参数下大伤害导致循环截断把粒子"打死"破坏守恒。
      var nh = Math.max(1, newHealth);
      var over = (-hp) % nh;
      hp = over === 0 ? 0 : nh - over;
      team = attackerTeam;
    }
    return { health: hp, team: team, converted: team !== targetTeam };
  }
  function healOutcome(health, defensePower) { return Math.min(MAX_HP - 1, health + defensePower); }
  // 纯函数：地形对「血量」的效果。危险区扣血但永不低于 0（粒子守恒：php>=0 仍存活）。
  function terrainHealth(tile, health, power) {
    if (tile === TERRAIN.DANGER) return health > power ? health - power : 0;
    if (tile === TERRAIN.MEDICINE) return Math.min(MAX_HP - 1, health + power);
    return health;
  }
  // 纯函数：地形对「移动」的效果。返回本 tick 的尝试次数：
  // 加速区 2 次、胶水区 2 次但成功率减半（用 tick 奇偶控制）、其余 1 次。
  function terrainMoves(tile, tick) {
    if (tile === TERRAIN.BOOST) return 2;
    if (tile === TERRAIN.GLUE) return 1;
    return 1;
  }
  // 纯函数：胶水区本 tick 是否允许移动（确定性相位，无需随机数）
  function terrainAllowsMove(tile, tick, fi) {
    if (tile === TERRAIN.GLUE) return ((tick + fi) & 1) === 0;
    return true;
  }

  // 纯函数：8 邻域 BFS 距离场，障碍不可通行、禁止穿角
  function computeDistanceField(blocked, gw, gh, sx, sy) {
    var dist = new Int32Array(gw * gh); dist.fill(INF);
    if (!inB(gw, gh, sx, sy) || blocked[idx(gw, sx, sy)]) return dist;
    var q = new Int32Array(gw * gh), head = 0, tail = 0;
    var start = idx(gw, sx, sy); dist[start] = 0; q[tail++] = start;
    while (head < tail) {
      var cur = q[head++], cx = cur % gw, cy = (cur - cx) / gw, d = dist[cur] + 1;
      for (var k = 0; k < 8; k++) {
        var ox = NEI8[k][0], oy = NEI8[k][1], nx = cx + ox, ny = cy + oy;
        if (!inB(gw, gh, nx, ny)) continue;
        var ni = idx(gw, nx, ny);
        if (blocked[ni] || dist[ni] <= d) continue;
        if (ox && oy && (blocked[idx(gw, cx + ox, cy)] || blocked[idx(gw, cx, cy + oy)])) continue;
        dist[ni] = d; q[tail++] = ni;
      }
    }
    return dist;
  }
  // 纯函数：距离场梯度（指向下降方向），返回单位向量与 12 方向索引
  function gradientAt(field, gw, gh, cx, cy) {
    if (!inB(gw, gh, cx, cy)) return { x: 0, y: 0, dir: 0 };
    var here = field[idx(gw, cx, cy)];
    if (here >= INF) return { x: 0, y: 0, dir: 0 };
    var vx = 0, vy = 0;
    for (var k = 0; k < 8; k++) {
      var ox = NEI8[k][0], oy = NEI8[k][1], nx = cx + ox, ny = cy + oy;
      if (!inB(gw, gh, nx, ny)) continue;
      var d = field[idx(gw, nx, ny)];
      if (d >= INF || d >= here) continue;
      if (ox && oy && (field[idx(gw, cx + ox, cy)] >= INF || field[idx(gw, cx, cy + oy)] >= INF)) continue;
      vx += ox; vy += oy;
    }
    var len = Math.hypot(vx, vy);
    if (len < 1e-9) return { x: 0, y: 0, dir: 0 };
    vx /= len; vy /= len;
    return { x: vx, y: vy, dir: vecToDir(vx, vy) };
  }
  function vecToDir(vx, vy) {
    var best = 0, bestDot = -2;
    for (var d = 0; d < 12; d++) {
      var l = Math.hypot(DIR_X[d], DIR_Y[d]);
      var dot = (vx * DIR_X[d] + vy * DIR_Y[d]) / l;
      if (dot > bestDot) { bestDot = dot; best = d; }
    }
    return best;
  }

  function rect(b, gw, gh, x0, y0, x1, y1) {
    for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++) if (inB(gw, gh, x, y)) b[idx(gw, x, y)] = 1;
  }
  function disc(b, gw, gh, cx, cy, r) {
    for (var y = cy - r; y <= cy + r; y++) for (var x = cx - r; x <= cx + r; x++)
      if (inB(gw, gh, x, y) && (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r) b[idx(gw, x, y)] = 1;
  }
  function ring(b, gw, gh, cx, cy, r, thick, gaps) {
    for (var y = cy - r - thick; y <= cy + r + thick; y++) for (var x = cx - r - thick; x <= cx + r + thick; x++) {
      if (!inB(gw, gh, x, y)) continue;
      var d = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
      if (d < r || d > r + thick) continue;
      if (gaps && gaps.length) {
        var a = Math.atan2(y - cy, x - cx), skip = false;
        for (var gi = 0; gi < gaps.length; gi++) {
          var da = Math.abs(((a - gaps[gi] + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          if (da < 0.3) { skip = true; break; }
        }
        if (skip) continue;
      }
      b[idx(gw, x, y)] = 1;
    }
  }
  function line(b, gw, gh, x0, y0, x1, y1, thick) {
    var dx = x1 - x0, dy = y1 - y0, n = Math.max(Math.abs(dx), Math.abs(dy));
    if (n < 1) n = 1;
    for (var i = 0; i <= n; i++) {
      var x = Math.round(x0 + dx * i / n), y = Math.round(y0 + dy * i / n);
      for (var oy = 0; oy < thick; oy++) for (var ox = 0; ox < thick; ox++)
        if (inB(gw, gh, x + ox, y + oy)) b[idx(gw, x + ox, y + oy)] = 1;
    }
  }
  var MAP_DEFS = [
    { id:'classic', name:'经典战场', build:function(b,gw,gh){
      var xL=Math.round(gw*0.33), xR=Math.round(gw*0.67), c=Math.round(gh*0.42), d=Math.round(gh*0.58);
      rect(b,gw,gh,xL,2,xL+1,c); rect(b,gw,gh,xL,d,xL+1,gh-3);
      rect(b,gw,gh,xR,2,xR+1,c); rect(b,gw,gh,xR,d,xR+1,gh-3);
      disc(b,gw,gh,Math.round(gw/2),Math.round(gh/2),Math.round(gw*0.035));
    }},
    { id:'columns', name:'列柱阵', build:function(b,gw,gh){
      for (var i=1;i<=5;i++) for (var j=1;j<=3;j++) disc(b,gw,gh,Math.round(gw*i/6),Math.round(gh*j/4),Math.round(gw*0.028));
    }},
    { id:'cross', name:'十字要塞', build:function(b,gw,gh){
      var cx=Math.round(gw/2),cy=Math.round(gh/2);
      rect(b,gw,gh,cx-1,2,cx+1,Math.round(gh*0.34)); rect(b,gw,gh,cx-1,Math.round(gh*0.66),cx+1,gh-3);
      rect(b,gw,gh,2,cy-1,Math.round(gw*0.3),cy+1); rect(b,gw,gh,Math.round(gw*0.7),cy-1,gw-3,cy+1);
    }},
    { id:'open', name:'开阔水域', build:function(b,gw,gh){
      disc(b,gw,gh,Math.round(gw/2),Math.round(gh/2),Math.round(gw*0.07));
      disc(b,gw,gh,Math.round(gw*0.22),Math.round(gh*0.5),Math.round(gw*0.03));
      disc(b,gw,gh,Math.round(gw*0.78),Math.round(gh*0.5),Math.round(gw*0.03));
    }},
    { id:'twin', name:'双子回廊', build:function(b,gw,gh){
      rect(b,gw,gh,Math.round(gw*0.42),2,Math.round(gw*0.43),Math.round(gh*0.42));
      rect(b,gw,gh,Math.round(gw*0.57),2,Math.round(gw*0.58),Math.round(gh*0.42));
      rect(b,gw,gh,Math.round(gw*0.42),Math.round(gh*0.58),Math.round(gw*0.43),gh-3);
      rect(b,gw,gh,Math.round(gw*0.57),Math.round(gh*0.58),Math.round(gw*0.58),gh-3);
      disc(b,gw,gh,Math.round(gw/2),Math.round(gh/2),Math.round(gw*0.03));
    }},
    { id:'maze', name:'迂回迷宫', build:function(b,gw,gh){
      rect(b,gw,gh,Math.round(gw*0.25),Math.round(gh*0.25),Math.round(gw*0.55),Math.round(gh*0.27));
      rect(b,gw,gh,Math.round(gw*0.45),Math.round(gh*0.25),Math.round(gw*0.47),Math.round(gh*0.75));
      rect(b,gw,gh,Math.round(gw*0.45),Math.round(gh*0.73),Math.round(gw*0.75),Math.round(gh*0.75));
      disc(b,gw,gh,Math.round(gw*0.2),Math.round(gh*0.72),Math.round(gw*0.03));
      disc(b,gw,gh,Math.round(gw*0.8),Math.round(gh*0.28),Math.round(gw*0.03));
    }},
    { id:'spiral', name:'螺旋回廊', build:function(b,gw,gh){
      var cx=Math.round(gw/2), cy=Math.round(gh/2), t=Math.max(2,Math.round(gw*0.012));
      var xL=Math.round(gw*0.16), xR=Math.round(gw*0.84), yTop=cy-2, yBot=Math.round(gh*0.82);
      var xIn=Math.round(gw*0.68), xIn2=Math.round(gw*0.36), yMid=Math.round(gh*0.34), yMid2=Math.round(gh*0.64), gap=Math.round(gw*0.05);
      // 外圈四边，每边开一道缺口使回廊贯通
      line(b,gw,gh,xL,yTop,Math.round(gw*0.46),yTop,t); line(b,gw,gh,Math.round(gw*0.46)+gap,yTop,xR,yTop,t);
      line(b,gw,gh,xR,yTop,xR,Math.round(gh*0.52),t); line(b,gw,gh,xR,Math.round(gh*0.52)+gap,xR,yBot,t);
      line(b,gw,gh,xR,yBot,Math.round(gw*0.54),yBot,t); line(b,gw,gh,Math.round(gw*0.54)-gap,yBot,xL,yBot,t);
      line(b,gw,gh,xL,yBot,xL,yMid,t);
      // 内圈两段，留出入口
      line(b,gw,gh,xL,yMid,xIn,yMid,t);
      line(b,gw,gh,xIn,yMid,xIn,yMid2-gap,t);
      line(b,gw,gh,xIn,yMid2,xIn2,yMid2,t);
    }},
    { id:'rings', name:'靶心环阵', build:function(b,gw,gh){
      var cx=Math.round(gw/2), cy=Math.round(gh/2), u=Math.min(gw,gh);
      ring(b,gw,gh,cx,cy,Math.round(u*0.16),Math.max(2,Math.round(u*0.015)),[0,Math.PI]);
      ring(b,gw,gh,cx,cy,Math.round(u*0.32),Math.max(2,Math.round(u*0.015)),[Math.PI/2,-Math.PI/2]);
      disc(b,gw,gh,cx,cy,Math.round(u*0.045));
      rect(b,gw,gh,cx-1,2,cx+1,Math.round(cy-u*0.16));
      rect(b,gw,gh,cx-1,Math.round(cy+u*0.16),cx+1,gh-3);
    }},
    { id:'checker', name:'棋盘格', build:function(b,gw,gh){
      var s=Math.round(gw*0.13), cell=Math.round(s*0.55);
      for(var gy=1;gy<gh-1;gy+=s) for(var gx=1;gx<gw-1;gx+=s) {
        var col=Math.floor(gx/s), row=Math.floor(gy/s);
        if((col+row)%2===0) rect(b,gw,gh,gx,gy,Math.min(gw-2,gx+cell),Math.min(gh-2,gy+cell));
      }
    }},
    { id:'flower', name:'六瓣花', build:function(b,gw,gh){
      var cx=Math.round(gw/2), cy=Math.round(gh/2), u=Math.min(gw,gh);
      for(var k=0;k<6;k++){var a=k*Math.PI/3;
        disc(b,gw,gh,Math.round(cx+Math.cos(a)*u*0.24),Math.round(cy+Math.sin(a)*u*0.24),Math.round(u*0.085));}
    }},
    { id:'hourglass', name:'沙漏隘口', build:function(b,gw,gh){
      var cy=Math.round(gh/2), t=Math.max(2,Math.round(gw*0.012));
      var hx=Math.round(gw*0.25);
      line(b,gw,gh,2,2,hx,Math.round(cy*0.45),t);
      line(b,gw,gh,gw-3,2,gw-hx,Math.round(cy*0.45),t);
      line(b,gw,gh,2,gh-3,hx,gh-Math.round(cy*0.45),t);
      line(b,gw,gh,gw-3,gh-3,gw-hx,gh-Math.round(cy*0.45),t);
    }},
    { id:'lanes', name:'三道闸·阔口', build:function(b,gw,gh){
      // v9：开口从 5 格扩到 15 格，消除粒子在闸口长期对峙
      var t=Math.max(2,Math.round(gw*0.012)), half=Math.round(gw*0.0375);
      var g1=Math.round(gw*0.28), g2=Math.round(gw*0.72);
      [0.3,0.5,0.7].forEach(function(f,i){
        var y=Math.round(gh*f), gap=i%2===0?g1:g2;
        rect(b,gw,gh,2,y,gap-half,y+t-1); rect(b,gw,gh,gap+half,y,gw-3,y+t-1);
      });
    }},
    { id:'diamond', name:'菱形阵', build:function(b,gw,gh){
      var cx=Math.round(gw/2), cy=Math.round(gh/2), rx=Math.round(gw*0.28), ry=Math.round(gh*0.3), t=Math.max(2,Math.round(gw*0.012));
      line(b,gw,gh,cx-rx,cy,cx-Math.round(rx*0.4),cy-Math.round(ry*0.4),t);
      line(b,gw,gh,cx+Math.round(rx*0.4),cy-Math.round(ry*0.4),cx+rx,cy,t);
      line(b,gw,gh,cx+rx,cy,cx+Math.round(rx*0.4),cy+Math.round(ry*0.4),t);
      line(b,gw,gh,cx-Math.round(rx*0.4),cy+Math.round(ry*0.4),cx-rx,cy,t);
      disc(b,gw,gh,cx,cy,Math.round(gw*0.022));
    }},
    { id:'waves', name:'潮汐波纹', build:function(b,gw,gh){
      var t=Math.max(2,Math.round(gw*0.012));
      var gapA=Math.round(gw*0.30), gapB=Math.round(gw*0.70), half=Math.round(gw*0.0375);
      for(var x=2;x<gw-2;x++){
        if(x>gapA-half&&x<gapA+half) continue;
        if(x>gapB-half&&x<gapB+half) continue;
        var y1=Math.round(gh*0.36+Math.sin(x*0.09)*gh*0.07);
        var y2=Math.round(gh*0.64+Math.sin(x*0.09+2.1)*gh*0.07);
        rect(b,gw,gh,x,y1,x,y1+t-1); rect(b,gw,gh,x,y2,x,y2+t-1);
      }
    }},
    // ===== v9 新增 8 张：统一约束「任意闸口 ≥ 11 格宽」，避免窄口无意义对峙 =====
    { id:'plaza', name:'中央广场', build:function(b,gw,gh){
      var cx=Math.round(gw/2),cy=Math.round(gh/2),u=Math.min(gw,gh);
      disc(b,gw,gh,cx,cy,Math.round(u*0.11));
      [[0.14,0.18],[0.86,0.18],[0.14,0.82],[0.86,0.82]].forEach(function(p){
        disc(b,gw,gh,Math.round(gw*p[0]),Math.round(gh*p[1]),Math.round(gw*0.045));
      });
    }},
    { id:'bridges', name:'三座宽桥', build:function(b,gw,gh){
      var t=Math.max(3,Math.round(gw*0.016)), half=Math.round(gw*0.04);
      [0.28,0.5,0.72].forEach(function(f,i){
        var y=Math.round(gh*f), gx=Math.round(gw*(i%2===0?0.32:0.68));
        rect(b,gw,gh,2,y,gx-half,y+t-1); rect(b,gw,gh,gx+half,y,gw-3,y+t-1);
      });
    }},
    { id:'fourwinds', name:'四方风道', build:function(b,gw,gh){
      var cx=Math.round(gw/2),cy=Math.round(gh/2),u=Math.min(gw,gh);
      rect(b,gw,gh,cx-2,2,cx+2,Math.round(gh*0.28));
      rect(b,gw,gh,cx-2,Math.round(gh*0.72),cx+2,gh-3);
      rect(b,gw,gh,2,cy-2,Math.round(gw*0.24),cy+2);
      rect(b,gw,gh,Math.round(gw*0.76),cy-2,gw-3,cy+2);
      disc(b,gw,gh,cx,cy,Math.round(u*0.05));
    }},
    { id:'islands', name:'群岛', build:function(b,gw,gh){
      var u=Math.min(gw,gh);
      [[0.22,0.3],[0.5,0.22],[0.78,0.3],[0.3,0.7],[0.7,0.7],[0.5,0.82]].forEach(function(p,i){
        disc(b,gw,gh,Math.round(gw*p[0]),Math.round(gh*p[1]),Math.round(u*(i%2?0.07:0.06)));
      });
    }},
    { id:'gates', name:'双层宽门', build:function(b,gw,gh){
      var t=Math.max(3,Math.round(gw*0.016)), gh2=Math.round(gh*0.5);
      [0.34,0.66].forEach(function(f){
        var x=Math.round(gw*f), half=Math.round(gh*0.11);
        rect(b,gw,gh,x,2,x+t-1,gh2-half); rect(b,gw,gh,x,gh2+half,x+t-1,gh-3);
      });
    }},
    { id:'arc', name:'弧阵', build:function(b,gw,gh){
      var cx=Math.round(gw/2),cy=Math.round(gh/2),u=Math.min(gw,gh);
      ring(b,gw,gh,cx,cy,Math.round(u*0.22),Math.max(3,Math.round(u*0.02)),[0.15,Math.PI-0.15]);
      ring(b,gw,gh,cx,cy,Math.round(u*0.34),Math.max(3,Math.round(u*0.02)),[Math.PI+0.15,-0.15]);
      disc(b,gw,gh,cx,cy,Math.round(u*0.045));
    }},
    { id:'splitfield', name:'三分场', build:function(b,gw,gh){
      var t=Math.max(3,Math.round(gw*0.016)), half=Math.round(gh*0.075);
      [0.34,0.66].forEach(function(f,i){
        var x=Math.round(gw*f), y=Math.round(gh*(i%2===0?0.36:0.64));
        rect(b,gw,gh,x,2,x+t-1,y-half); rect(b,gw,gh,x,y+half,x+t-1,gh-3);
      });
    }},
    { id:'meadow', name:'林间空地', build:function(b,gw,gh){
      var u=Math.min(gw,gh);
      [[0.18,0.5],[0.82,0.5],[0.5,0.16],[0.5,0.84],[0.28,0.28],[0.72,0.72]].forEach(function(p){
        disc(b,gw,gh,Math.round(gw*p[0]),Math.round(gh*p[1]),Math.round(u*0.055));
      });
      disc(b,gw,gh,Math.round(gw/2),Math.round(gh/2),Math.round(u*0.045));
    }}
  ];
  // P1-1 纯函数：把比例坐标的传送门定义落到具体网格，避开边界墙
  function buildPortals(gw, gh, mapId, blocked) {
    var defs = PORTAL_DEFS[mapId];
    if (!defs) return [];
    var out = [];
    for (var i = 0; i < defs.length; i++) {
      var d = defs[i];
      var ax = clamp(Math.round(d[0]*gw), 2, gw-3), ay = clamp(Math.round(d[1]*gh), 2, gh-3);
      var bx = clamp(Math.round(d[2]*gw), 2, gw-3), by = clamp(Math.round(d[3]*gh), 2, gh-3);
      if (blocked && (blocked[idx(gw,ax,ay)] || blocked[idx(gw,bx,by)])) continue;
      out.push({ ax:ax, ay:ay, bx:bx, by:by });
    }
    return out;
  }
  function buildArena(gw, gh, mapId) {
    var b = new Uint8Array(gw * gh);
    rect(b,gw,gh,0,0,gw-1,1); rect(b,gw,gh,0,gh-2,gw-1,gh-1);
    rect(b,gw,gh,0,0,1,gh-1); rect(b,gw,gh,gw-2,0,gw-1,gh-1);
    var def = MAP_DEFS[0];
    for (var i = 0; i < MAP_DEFS.length; i++) if (MAP_DEFS[i].id === mapId) def = MAP_DEFS[i];
    def.build(b, gw, gh);
    return b;
  }
  // v4：地形层。返回 Uint8Array，值见 TERRAIN；只在非墙格着地形，不影响 blocked/连通性。
  function tRect(t, b, gw, gh, x0, y0, x1, y1, v) {
    for (var y = y0; y <= y1; y++) for (var x = x0; x <= x1; x++)
      if (inB(gw, gh, x, y) && !b[idx(gw, x, y)]) t[idx(gw, x, y)] = v;
  }
  function tDisc(t, b, gw, gh, cx, cy, r, v) {
    for (var y = cy - r; y <= cy + r; y++) for (var x = cx - r; x <= cx + r; x++)
      if (inB(gw, gh, x, y) && !b[idx(gw, x, y)] && (x-cx)*(x-cx)+(y-cy)*(y-cy) <= r*r) t[idx(gw, x, y)] = v;
  }
  function buildTerrain(gw, gh, mapId, shuffleSeed) {
    var t = new Uint8Array(gw * gh);
    var b = buildArena(gw, gh, mapId);
    var cx = Math.round(gw/2), cy = Math.round(gh/2), u = Math.min(gw, gh);
    if (mapId === 'classic' || mapId === 'maze') {
      tDisc(t,b,gw,gh,cx,cy,Math.round(u*0.09),TERRAIN.MEDICINE);
      tRect(t,b,gw,gh,Math.round(gw*0.42),Math.round(gh*0.12),Math.round(gw*0.58),Math.round(gh*0.20),TERRAIN.BOOST);
      tRect(t,b,gw,gh,Math.round(gw*0.42),Math.round(gh*0.80),Math.round(gw*0.58),Math.round(gh*0.88),TERRAIN.BOOST);
    } else if (mapId === 'columns' || mapId === 'flower') {
      for (var i=1;i<=5;i++) for (var j=1;j<=3;j++)
        tDisc(t,b,gw,gh,Math.round(gw*i/6),Math.round(gh*j/4),Math.round(u*0.035),TERRAIN.MEDICINE);
      tRect(t,b,gw,gh,2,cy-1,gw-3,cy+1,TERRAIN.DANGER);
    } else if (mapId === 'rings' || mapId === 'diamond') {
      tDisc(t,b,gw,gh,cx,cy,Math.round(u*0.045),TERRAIN.MEDICINE);
      tDisc(t,b,gw,gh,cx,cy,Math.round(u*0.24),Math.round(u*0.035),TERRAIN.BOOST);
    } else if (mapId === 'hourglass' || mapId === 'lanes' || mapId === 'waves') {
      tRect(t,b,gw,gh,Math.round(gw*0.40),Math.round(gh*0.46),Math.round(gw*0.60),Math.round(gh*0.54),TERRAIN.DANGER);
      tRect(t,b,gw,gh,2,Math.round(gh*0.12),Math.round(gw*0.10),Math.round(gh*0.30),TERRAIN.BOOST);
      tRect(t,b,gw,gh,Math.round(gw*0.90),Math.round(gh*0.70),gw-3,Math.round(gh*0.88),TERRAIN.BOOST);
    } else if (mapId === 'spiral' || mapId === 'twin' || mapId === 'cross') {
      tRect(t,b,gw,gh,2,Math.round(gh*0.45),Math.round(gw*0.16),Math.round(gh*0.55),TERRAIN.GLUE);
      tRect(t,b,gw,gh,Math.round(gw*0.84),Math.round(gh*0.45),gw-3,Math.round(gh*0.55),TERRAIN.GLUE);
      tDisc(t,b,gw,gh,cx,cy,Math.round(u*0.06),TERRAIN.MEDICINE);
    } else if (mapId === 'checker' || mapId === 'open') {
      var s=Math.round(gw*0.13);
      for (var gy=1;gy<gh-1;gy+=s) for (var gx=1;gx<gw-1;gx+=s) {
        var col=Math.floor(gx/s), row=Math.floor(gy/s);
        if ((col+row)%2===1) tRect(t,b,gw,gh,gx,gy,Math.min(gw-2,gx+Math.round(s*0.4)),Math.min(gh-2,gy+Math.round(s*0.4)),TERRAIN.DANGER);
      }
      tDisc(t,b,gw,gh,cx,cy,Math.round(u*0.06),TERRAIN.MEDICINE);
    }
    // P2-2 地形随局扰动：按 seed 确定性镜像，仅换地形不换障碍，连通性不变
    if (shuffleSeed) {
      var rr = makeRng(shuffleSeed >>> 0)();
      if (rr < 0.34) {
        var tm = new Uint8Array(t.length);
        for (var my = 0; my < gh; my++) for (var mx = 0; mx < gw; mx++)
          tm[idx(gw, gw-1-mx, my)] = t[idx(gw, mx, my)];
        return tm;
      } else if (rr < 0.68) {
        var tm2 = new Uint8Array(t.length);
        for (var my2 = 0; my2 < gh; my2++) for (var mx2 = 0; mx2 < gw; mx2++)
          tm2[idx(gw, mx2, gh-1-my2)] = t[idx(gw, mx2, my2)];
        return tm2;
      }
    }
    return t;
  }
  function spawnSpots(gw, gh, n) {
    var grid = [[1/6,1/4],[1/2,1/4],[5/6,1/4],[1/6,3/4],[1/2,3/4],[5/6,3/4]];
    var out = [];
    for (var i = 0; i < n; i++) { var p = grid[i % 6]; out.push([Math.round(gw*p[0]),Math.round(gh*p[1])]); }
    return out;
  }
  function findPassableNear(blocked, gw, gh, sx, sy) {
    if (inB(gw,gh,sx,sy) && !blocked[idx(gw,sx,sy)]) return [sx,sy];
    for (var r = 1; r < Math.max(gw, gh); r++) {
      for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        var x = sx + dx, y = sy + dy;
        if (inB(gw,gh,x,y) && !blocked[idx(gw,x,y)]) return [x,y];
      }
    }
    return [sx,sy];
  }
  function judgeWinner(counts, total, timeLeft) {
    for (var t = 0; t < counts.length; t++) if (counts[t] === total) return { over:true, winner:t, reason:'domination' };
    if (timeLeft <= 0) {
      var best = 0;
      for (var i = 1; i < counts.length; i++) if (counts[i] > counts[best]) best = i;
      return { over:true, winner:best, reason:'timeout' };
    }
    return { over:false, winner:-1, reason:'' };
  }
  // v4 纯函数：据点争夺。统计据点圆内各队粒子，某队独占并累计 holdNeed 秒即胜。
  // 设计对齐 LW6 deathmatch 计分思想；未独占则 charge 逐步衰减，避免反复横跳刷分。
  function strongholdOutcome(w, dt) {
    var sh=w.stronghold, gw=w.gw, r2=sh.r*sh.r;
    var inside=new Int32Array(w.nTeams);
    for (var i=0;i<w.total;i++) {
      if (w.php[i]<0) continue;
      var dx=w.px[i]-sh.x, dy=w.py[i]-sh.y;
      if (dx*dx+dy*dy<=r2) inside[w.pteam[i]]++;
    }
    var leader=-1, best=0, tie=false;
    for (var t=0;t<w.nTeams;t++) {
      if (inside[t]>best) { best=inside[t]; leader=t; tie=false; }
      else if (inside[t]===best && best>0) tie=true;
    }
    if (leader<0 || tie || best===0) {
      sh.charge=Math.max(0,sh.charge-dt*0.5); // 失守：进度回退但不立即清零
      return { over:false, winner:-1, reason:'', controller:-1, strength:0 };
    }
    if (sh.hold!==leader) { sh.hold=leader; sh.charge=0; } // 易主重置
    sh.charge+=dt;
    if (sh.charge>=sh.need) return { over:true, winner:leader, reason:'stronghold', controller:leader, strength:best };
    return { over:false, winner:-1, reason:'', controller:leader, strength:best };
  }

  function createWorld(opts) {
    opts = opts || {};
    var gw = opts.gw || 200, gh = opts.gh || 125;
    var n = clamp(opts.teams || 4, 2, 6);
    var mapId = opts.map || 'classic';
    var blocked = buildArena(gw, gh, mapId);
    // P2-2 仅 opt-in 时按种子扰动地形，默认保持原样（兼容既有布局与测试）
    var terrain = buildTerrain(gw, gh, mapId, opts.shuffleTerrain ? (opts.seed || 20261127) : 0);
    var mode = opts.mode || 'conquest_default'; // v4: 'elimination' 纯吞并 | 'stronghold' 据点争夺
    // 据点圆心：中心若被障碍占据，螺旋外扩找开阔格，确保据点内有可通行区域
    var sc = findPassableNear(blocked, gw, gh, Math.round(gw/2), Math.round(gh/2));
    var shR = Math.max(4, Math.round(Math.min(gw,gh)*0.075));
    var spots = spawnSpots(gw, gh, n);
    var cfg = {
      attack: clamp(opts.attack === undefined ? DEFAULT.attack : opts.attack, 0, 32),
      defense: clamp(opts.defense === undefined ? DEFAULT.defense : opts.defense, 0, 32),
      health: clamp(opts.health === undefined ? DEFAULT.health : opts.health, 0, 32),
      influence: clamp(opts.influence === undefined ? DEFAULT.influence : opts.influence, 0, 32),
      army: clamp(opts.army === undefined ? DEFAULT.army : opts.army, 0, 32)
    };
    var teams = spots.map(function (s, t) {
      var p = findPassableNear(blocked, gw, gh, s[0], s[1]);
      return { id:t, name:TEAM_NAMES[t], color:TEAM_COLORS[t], gx:p[0], gy:p[1],
        x:p[0]+0.5, y:p[1]+0.5, tx:p[0]+0.5, ty:p[1]+0.5, isAI:t !== 0, active:true,
        gx2:p[0], gy2:p[1], x2:p[0]+0.5, y2:p[1]+0.5, tx2:p[0]+0.5, ty2:p[1]+0.5, split:false };
    });
    var room = 0;
    for (var i = 0; i < gw*gh; i++) if (!blocked[i]) room++;
    var fill = FILL_TABLE[cfg.army];
    var per = Math.max(1, Math.floor(room * fill / 100 / n));
    var neutralPer = opts.neutral ? Math.max(2, Math.floor(per * 0.35)) : 0;
    var total = per * n + neutralPer;
    var w = {
      gw:gw, gh:gh, width:gw, height:gh, cell:1, blocked:blocked, terrain:terrain, teams:teams, nTeams:n,
      total:total, perTeam:per, cfg:cfg, room:room, map:mapId, mode:mode,
      stronghold:{ x:sc[0], y:sc[1], r:shR, hold:-1, charge:0, need:(opts.holdNeed||12) },
      px:new Int16Array(total), py:new Int16Array(total),
      php:new Int16Array(total), pteam:new Int8Array(total), pdir:new Int8Array(total),
      places:new Int32Array(gw*gh).fill(-1),
      counts:new Int32Array(n).fill(per), fields:[], dirty:new Uint8Array(n).fill(1),
      fields2:[], dirty2:new Uint8Array(n).fill(1),
      clock:2, tick:0, timeLeft:(opts.time === undefined ? DEFAULT.time : opts.time),
      rng:(opts.seed || 20261127) >>> 0, seed:opts.seed || 20261127,
      result:null, stats:{ attacks:0, converts:0, heals:0, teleports:0 }, active:new Int32Array(n),
      cursorSpeed:opts.cursorSpeed || 4, ai:[],
      // v8 新字段（均为 opt-in；默认值保证旧行为不变）
      portals: opts.portals ? buildPortals(gw, gh, mapId, blocked) : [],
      neutral: !!opts.neutral, neutralCount:0,
      aiLevel: clamp(opts.aiLevel === undefined ? 1 : opts.aiLevel, 0, 2),
      aiPersona: opts.aiPersona || 'classic',
      dash: { active:0, cd:0, duration:(opts.dashDuration||0.9), cooldown:(opts.dashCooldown||5) },
      milestones: [], events:[]
    };
    // PHP 默认 -1（死亡），确保中立粒子放不满时不会留下 alive 的幽灵粒子
    w.php.fill(-1);
    var rnd = makeRng(w.seed);
    for (var t = 0; t < n; t++) {
      var sp = teams[t];
      var xmin=sp.gx, xmax=sp.gx, ymin=sp.gy, ymax=sp.gy, placed=0;
      while (placed < per) {
        var base = t * per + placed;
        var x=xmin; while (x<=xmax && placed<per) { if (place(w,x,ymin,t,t*per+placed)) placed++; x++; }
        if (xmax<gw-2) xmax++;
        var y=ymin; while (y<=ymax && placed<per) { if (place(w,xmax,y,t,t*per+placed)) placed++; y++; }
        if (ymax<gh-2) ymax++;
        x=xmax; while (x>=xmin && placed<per) { if (place(w,x,ymax,t,t*per+placed)) placed++; x--; }
        if (xmin>1) xmin--;
        y=ymax; while (y>=ymin && placed<per) { if (place(w,xmin,y,t,t*per+placed)) placed++; y--; }
        if (ymin>1) ymin--;
        if (xmin<=1 && xmax>=gw-2 && ymin<=1 && ymax>=gh-2) break;
      }
      var sx=0, sy=0, cnt=0;
      for (var k=0;k<total;k++) if (w.pteam[k]===t && w.php[k]>=0) { sx+=w.px[k]; sy+=w.py[k]; cnt++; }
      if (cnt>0) { var cp=findPassableNear(blocked,gw,gh,Math.round(sx/cnt),Math.round(sy/cnt)); teams[t].gx=cp[0]; teams[t].gy=cp[1]; teams[t].x=cp[0]+0.5; teams[t].y=cp[1]+0.5; teams[t].tx=teams[t].x; teams[t].ty=teams[t].y; }
      w.ai.push({ tx:teams[t].x, ty:teams[t].y, moveLeft:0, waitLeft:(seedMix(w.seed,t)%17), rng:(12345 + t*7919 + seedMix(w.seed,t)*2654435761)>>>0, homeX:teams[t].x, homeY:teams[t].y });
    }
    // P0-3 中立争夺核心：从地图中心螺旋外扩，均匀铺开静止的中立珠
    if (neutralPer > 0) {
      var nc = findPassableNear(blocked, gw, gh, Math.round(gw/2), Math.round(gh/2));
      var placedN = 0;
      for (var rad = 0; rad < Math.max(gw, gh) && placedN < neutralPer; rad++) {
        for (var yy = -rad; yy <= rad && placedN < neutralPer; yy++) {
          for (var xx = -rad; xx <= rad && placedN < neutralPer; xx++) {
            if (rad > 0 && Math.abs(xx) !== rad && Math.abs(yy) !== rad) continue;
            if (place(w, nc[0]+xx, nc[1]+yy, NEUTRAL_TEAM, per*n+placedN)) placedN++;
          }
        }
      }
      w.neutralCount = placedN;
      // 若放不满，收紧 total 到实际存活数，保证守恒判定成立
      if (placedN !== neutralPer) {
        var aliveN = 0;
        for (var ak = 0; ak < total; ak++) if (w.php[ak] >= 0) aliveN++;
        w.total = aliveN;
      }
    }
    w.counts.fill(0);
    for (var k2=0;k2<total;k2++) if (w.php[k2]>=0 && w.pteam[k2]>=0) w.counts[w.pteam[k2]]++;
    for (var q=0;q<n;q++) {
      w.fields.push(computeDistanceField(blocked,gw,gh,teams[q].gx,teams[q].gy));
      w.fields2.push(computeDistanceField(blocked,gw,gh,teams[q].gx2,teams[q].gy2));
    }
    return w;
  }
  function place(w, x, y, team, fi) {
    var gw=w.gw, gh=w.gh;
    if (fi === undefined || fi < 0 || fi >= w.total) return false;
    if (x<1||y<1||x>=gw-1||y>=gh-1) return false;
    var i = idx(gw,x,y);
    if (w.blocked[i] || w.places[i]>=0) return false;
    w.px[fi]=x; w.py[fi]=y; w.php[fi]=MAX_HP-1; w.pteam[fi]=team; w.places[i]=fi;
    return true;
  }
  // P1-1 纯函数：传送一个粒子到目标格。占用冲突则放弃，绝不破坏 places/php 守恒
  function teleport(w, fi, tx, ty) {
    if (!inB(w.gw, w.gh, tx, ty)) return false;
    var di = idx(w.gw, tx, ty);
    if (w.blocked[di] || w.places[di] >= 0) return false;
    var si = idx(w.gw, w.px[fi], w.py[fi]);
    w.places[si] = -1; w.places[di] = fi;
    w.px[fi] = tx; w.py[fi] = ty;
    w.stats.teleports++;
    return true;
  }
  function nextRandom(w) { w.rng=(Math.imul(w.rng,1664525)+1013904223)>>>0; return w.rng/4294967296; }
  function seedMix(seed, t) { var h=(seed ^ Math.imul(t+1, 0x9e3779b9))>>>0; h^=h>>>16; h=Math.imul(h,0x85ebca6b)>>>0; h^=h>>>13; return h>>>0; }
  function aiRand(st) { st.rng^=st.rng<<13; st.rng^=st.rng>>>7; st.rng^=st.rng<<17; st.rng>>>=0; return st.rng/4294967296; }

  function aiStep(w, dt) {
    var lv = AI_LEVELS[w.aiLevel] || AI_LEVELS[1];
    var persona = w.aiPersona || 'classic';
    for (var t=1;t<w.nTeams;t++) {
      var tm=w.teams[t], st=w.ai[t];
      if (tm.isAI === false) continue; // P1-3 本地双人：该队由人类控制，跳过 AI
      if (st.waitLeft>0) { st.waitLeft-=1; continue; }
      if (st.moveLeft>0) {
        if (Math.abs(tm.x-st.tx)<=2 && Math.abs(tm.y-st.ty)<=2) {
          st.moveLeft=0; st.waitLeft=lv.waitBase+Math.floor(aiRand(st)*lv.waitVar); continue;
        }
        st.moveLeft-=1;
        if (st.moveLeft===0) st.waitLeft=lv.waitBase+Math.floor(aiRand(st)*lv.waitVar);
        moveCursorToward(w, tm, st.tx, st.ty, dt, lv.speed); continue;
      }
      var count=0, tries=0, pool=[];
      while (tries<10000 && count<lv.sample) {
        tries++;
        var i=Math.floor(aiRand(st)*w.total);
        if (w.php[i]<0 || w.pteam[i]===t) continue;
        var dx=Math.abs(w.px[i]-tm.x), dy=Math.abs(w.py[i]-tm.y);
        var d=dx+dy;
        // 人格评分：aggressive 偏好敌方密集方向，defensive 偏好己方半场，opportunist 偏好残血目标
        var homeD = Math.abs(w.px[i]-st.homeX) + Math.abs(w.py[i]-st.homeY);
        pool.push([w.px[i], w.py[i], d, w.php[i], homeD]); count++;
      }
      if (!pool.length) continue;
      if (persona === 'opportunist') pool.sort(function(a,b){ return a[3]-b[3] || a[2]-b[2]; });
      else if (persona === 'defensive') pool.sort(function(a,b){ return a[4]-b[4] || a[2]-b[2]; });
      else pool.sort(function(a,b){ return a[2]-b[2]; });
      var pickCount = persona === 'aggressive' ? 1 : lv.pick;
      var pick=pool[Math.floor(aiRand(st)*Math.min(pickCount,pool.length))];
      st.tx=pick[0]; st.ty=pick[1];
      var dist=Math.min(100, Math.max(Math.abs(pick[0]-tm.x), Math.abs(pick[1]-tm.y)));
      st.moveLeft=dist+5;
      moveCursorToward(w, tm, st.tx, st.ty, dt, lv.speed);
    }
  }
  function moveCursorToward(w, tm, tx, ty, dt, speedMul) {
    var speed = (4 + (w.cursorSpeed || 4)) * 2.2 * dt * 60 * (speedMul || 1);
    var dx=tx-tm.x, dy=ty-tm.y, len=Math.hypot(dx,dy);
    if (len<0.5) return;
    var step=Math.min(len,speed); dx=dx/len*step; dy=dy/len*step;
    var nx=clamp(tm.x+dx,2,w.gw-3), ny=clamp(tm.y+dy,2,w.gh-3);
    if (!w.blocked[idx(w.gw,Math.floor(nx),Math.floor(ny))]) { tm.x=nx; tm.y=ny; }
    else {
      if (!w.blocked[idx(w.gw,Math.floor(nx),Math.floor(tm.y))]) tm.x=nx;
      if (!w.blocked[idx(w.gw,Math.floor(tm.x),Math.floor(ny))]) tm.y=ny;
    }
    var gx=Math.floor(tm.x), gy=Math.floor(tm.y);
    if (gx!==tm.gx||gy!==tm.gy) { tm.gx=gx; tm.gy=gy; w.dirty[tm.id]=1; }
  }
  // 第二光标专用移动：更新 gx2/gy2 与 dirty2，主场字段不动
  function moveCursor2Toward(w, tm, tx, ty, dt) {
    var speed = (4 + (w.cursorSpeed || 4)) * 2.2 * dt * 60;
    var dx=tx-tm.x2, dy=ty-tm.y2, len=Math.hypot(dx,dy);
    if (len<0.5) return;
    var step=Math.min(len,speed); dx=dx/len*step; dy=dy/len*step;
    var nx=clamp(tm.x2+dx,2,w.gw-3), ny=clamp(tm.y2+dy,2,w.gh-3);
    if (!w.blocked[idx(w.gw,Math.floor(nx),Math.floor(ny))]) { tm.x2=nx; tm.y2=ny; }
    else {
      if (!w.blocked[idx(w.gw,Math.floor(nx),Math.floor(tm.y2))]) tm.x2=nx;
      if (!w.blocked[idx(w.gw,Math.floor(tm.x2),Math.floor(ny))]) tm.y2=ny;
    }
    var gx=Math.floor(tm.x2), gy=Math.floor(tm.y2);
    if (gx!==tm.gx2||gy!==tm.gy2) { tm.gx2=gx; tm.gy2=gy; w.dirty2[tm.id]=1; }
  }
  function movePlayerCursor(w, dt) {
    var tm=w.teams[0];
    // P1-2 冲刺：内核只读取 active 时长，速度倍率确定、不影响粒子守恒
    var dashMul = (w.dash && w.dash.active > 0) ? 2.6 : 1;
    moveCursorToward(w, tm, tm.tx, tm.ty, dt, dashMul);
    if (tm.split) moveCursor2Toward(w, tm, tm.tx2, tm.ty2, dt);
  }

  // P2-3 纯函数：里程碑检测。events 只追加一次，UI 按索引消费
  function checkMilestones(w) {
    var ms = w.milestones;
    function add(id, text) {
      for (var a = 0; a < ms.length; a++) if (ms[a].id === id) return;
      ms.push({ id:id, text:text, tick:w.tick });
      w.events.push({ id:id, text:text, tick:w.tick });
    }
    if (w.stats.converts >= 1) add('first_convert', '首次同化敌军');
    if (w.stats.converts >= 10) add('convert10', '累计同化 10 名敌军');
    if (w.stats.converts >= 30) add('convert30', '累计同化 30 名敌军');
    var mine = w.counts[0] || 0, total = w.total || 1;
    if (mine >= total * 0.25) add('quarter', '部队规模达到 25%');
    if (mine >= total * 0.50) add('half', '部队规模达到 50%');
    if (mine >= total * 0.75) add('threequarter', '部队规模达到 75%');
    for (var t = 1; t < w.nTeams; t++) {
      if (w.counts[t] === 0 && w.mode !== 'elimination') continue;
      if (w.counts[t] === 0) add('elim'+t, w.teams[t].name + ' 已被淘汰');
    }
  }
  function step(w, dt) {
    if (w.result && w.result.over) return w;
    w.tick++; w.clock++;
    if (w.dash) {
      if (w.dash.active > 0) w.dash.active = Math.max(0, w.dash.active - dt);
      if (w.dash.cd > 0) w.dash.cd = Math.max(0, w.dash.cd - dt);
    }
    aiStep(w, dt);
    movePlayerCursor(w, dt);
    for (var t=0;t<w.nTeams;t++) {
      if (w.dirty[t]) {
        w.fields[t]=computeDistanceField(w.blocked,w.gw,w.gh,w.teams[t].gx,w.teams[t].gy);
        w.dirty[t]=0;
      }
      if (w.dirty2[t]) {
        w.fields2[t]=computeDistanceField(w.blocked,w.gw,w.gh,w.teams[t].gx2,w.teams[t].gy2);
        w.dirty2[t]=0;
      }
    }
    w.active.fill(0);
    for (var k=0;k<w.total;k++) if (w.php[k]>=0 && w.pteam[k]>=0) w.active[w.pteam[k]]++;
    var cp = computeCombatParams(w.active, w.nTeams, w.total, w.cfg.attack, w.cfg.defense, w.cfg.health, w.cfg.influence);
    var table = (w.clock/3|0) % 2, start = (w.clock/6|0) % 12;
    var hz = Math.max(1, MAX_HP >> 5); // 地形伤害/治疗强度，避免秒变 0
    for (var fi=0; fi<w.total; fi++) {
      if (w.php[fi]<0) continue;
      // P0-3 中立粒子静止：不移动、不主动攻击；但仍作为他人攻击目标参与同化
      if (w.pteam[fi] < 0) continue;
      var team=w.pteam[fi], fx=w.px[fi], fy=w.py[fi];
      var hereTile=w.terrain[idx(w.gw,fx,fy)];
      // v4 地形血量：危险扣血、治疗回血；terrainHealth 保证 php>=0，粒子守恒不被破坏
      if (hereTile===TERRAIN.DANGER || hereTile===TERRAIN.MEDICINE)
        w.php[fi]=terrainHealth(hereTile,w.php[fi],hz);
      // v4 双光标分兵：玩家队按粒子序号奇偶分流到第二场
      var field = (team===0 && w.teams[0].split && (fi & 1)) ? w.fields2[team] : w.fields[team];
      // v4 胶水区：本 tick 不允许移动时跳过移动尝试，直接进入战斗判定
      var g=gradientAt(field,w.gw,w.gh,fx,fy);
      var dir=g.dir;
      if (g.x===0 && g.y===0) dir = start % 12;
      var mdirs=MOVE_DIR[table][dir];
      var moved=false, tried=[0,0,0,0,0];
      var moves=terrainMoves(hereTile,w.tick);
      for (var mv=0; mv<moves && !moved; mv++) {
        if (!terrainAllowsMove(hereTile,w.tick,fi)) break;
        // 每步从实时坐标出发，杜绝一步占两格破坏守恒
        var sx=w.px[fi], sy=w.py[fi];
        for (var p=0;p<5;p++) {
          var td=mdirs[p], nx=sx+DIR_X[td], ny=sy+DIR_Y[td];
          tried[p]=idx(w.gw,nx,ny);
          if (inB(w.gw,w.gh,nx,ny) && !w.blocked[idx(w.gw,nx,ny)] && w.places[tried[p]]<0) {
            w.places[idx(w.gw,sx,sy)]=-1; w.places[tried[p]]=fi;
            w.px[fi]=nx; w.py[fi]=ny; w.pdir[fi]=td; moved=true; break;
          }
        }
      }
      if (moved) {
        // P1-1 传送门：踏入入口即传到出口（出口被占则留在原地），双向可用
        if (w.portals && w.portals.length) {
          var cur = idx(w.gw, w.px[fi], w.py[fi]);
          for (var pi = 0; pi < w.portals.length; pi++) {
            var pl = w.portals[pi];
            if (cur === idx(w.gw, pl.ax, pl.ay)) { teleport(w, fi, pl.bx, pl.by); break; }
            if (cur === idx(w.gw, pl.bx, pl.by)) { teleport(w, fi, pl.ax, pl.ay); break; }
          }
        }
        continue;
      }
      var ni0=tried[0], tf=w.places[ni0];
      if (tf>=0 && tf!==fi && w.pteam[tf]!==team) {
        var res=combatOutcome(w.pteam[tf],w.php[tf],team,true,cp.attack[team],cp.health[team]);
        w.stats.attacks++;
        w.php[tf]=res.health; w.pteam[tf]=res.team;
        if (res.converted) w.stats.converts++;
        continue;
      }
      for (var s=1;s<=2;s++) {
        var ni=tried[s], tj=w.places[ni];
        if (tj>=0 && tj!==fi && w.pteam[tj]!==team) {
          var rr=combatOutcome(w.pteam[tj],w.php[tj],team,false,cp.attack[team],cp.health[team]);
          w.stats.attacks++;
          w.php[tj]=rr.health; w.pteam[tj]=rr.team;
          if (rr.converted) w.stats.converts++;
          break;
        }
      }
      var front=w.places[ni0];
      if (front>=0 && front!==fi && w.pteam[front]===team) {
        w.php[front]=healOutcome(w.php[front],cp.defense[team]); w.stats.heals++;
      }
    }
    w.counts.fill(0);
    for (var k3=0;k3<w.total;k3++) if (w.php[k3]>=0 && w.pteam[k3]>=0) w.counts[w.pteam[k3]]++;
    w.timeLeft=Math.max(0,w.timeLeft-dt);
    // P2-3 战况里程碑：只在状态首次跨过阈值时写入 events，供 UI 弹提示
    checkMilestones(w);
    // 胜负判定统一为两条铁律(v5.0.0 修复)：某队吞并全部粒子，或时间到按粒子最多者胜。
    // 据点仅作战术目标展示（进度/控制者），不提前终止战斗、不改变胜负。
    var base=judgeWinner(w.counts,w.total,w.timeLeft);
    if (w.mode==='stronghold') {
      var sh=strongholdOutcome(w,dt);
      w.stronghold.controller=sh.controller; w.stronghold.strength=sh.strength;
    }
    w.result=base;
    return w;
  }

  function hexToAbgr(hex, level) {
    var r=parseInt(hex.slice(1,3),16), g=parseInt(hex.slice(3,5),16), b=parseInt(hex.slice(5,7),16);
    var f=0.4+0.6*level/6;
    return (255<<24)|(Math.round(b*f)<<16)|(Math.round(g*f)<<8)|Math.round(r*f);
  }
  // 纯函数：把战场写入 Uint32 像素缓冲（小端 ABGR）
  function renderField(w, buf32) {
    var n=w.gw*w.gh;
    for (var i=0;i<n;i++) buf32[i]=w.blocked[i] ? 0xff38332a : 0xff1b1512;
    var pal=[];
    for (var t=0;t<w.nTeams;t++) { pal[t]=[]; for (var l=0;l<7;l++) pal[t][l]=hexToAbgr(TEAM_COLORS[t],l); }
    pal[TEAM_COLORS.length]=[];
    for (var nl=0;nl<7;nl++) pal[TEAM_COLORS.length][nl]=hexToAbgr('#9BA3AE',nl);
    for (var fi=0;fi<w.total;fi++) {
      if (w.php[fi]<0) continue;
      var lvl=Math.min(6, Math.floor(w.php[fi]/(MAX_HP-1)*6));
      var pt=w.pteam[fi];
      buf32[idx(w.gw,w.px[fi],w.py[fi])]=pal[pt<0?TEAM_COLORS.length:pt][lvl];
    }
  }

  var RENDER_SCALE = 6;
  function abgr(r, g, b) { return (255 << 24) | (b << 16) | (g << 8) | r; }
  function shade(hex, f) {
    var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return abgr(clamp(Math.round(r * f), 0, 255), clamp(Math.round(g * f), 0, 255), clamp(Math.round(b * f), 0, 255));
  }
  // 纯函数：珠子调色板 = 队伍 × 7级血量 × {底,高光,暗边}
  function beadPalette() {
    var pal = [];
    for (var t = 0; t < TEAM_COLORS.length; t++) {
      pal[t] = [];
      for (var l = 0; l < 7; l++) {
        var base = 0.58 + 0.42 * l / 6;
        pal[t][l] = { body: shade(TEAM_COLORS[t], base), hi: shade(TEAM_COLORS[t], Math.min(1.32, base * 1.30)), lo: shade(TEAM_COLORS[t], base * 0.62) };
      }
    }
    // v8：中立粒子调色板（灰白珠），索引 = TEAM_COLORS.length
    var neutralHex = '#9BA3AE';
    pal[TEAM_COLORS.length] = [];
    for (var nl = 0; nl < 7; nl++) {
      var nb = 0.58 + 0.42 * nl / 6;
      pal[TEAM_COLORS.length][nl] = { body: shade(neutralHex, nb), hi: shade(neutralHex, Math.min(1.32, nb*1.30)), lo: shade(neutralHex, nb*0.62) };
    }
    return pal;
  }
  // 纯函数：超采样渲染 —— 每个粒子画成带高光/暗边的圆润珠子
  // buf32 长度必须 = gw*gh*scale*scale（小端 ABGR）
  function renderBeads(w, buf32, scale, pal) {
    scale = scale || RENDER_SCALE;
    var RW = w.gw * scale, RH = w.gh * scale, s2 = scale * scale;
    if (buf32.length < RW * RH) return;
    var bg = abgr(23, 18, 16), bgAlt = abgr(27, 21, 18);
    var rock = abgr(58, 52, 46), rockTop = abgr(86, 78, 68), rockLo = abgr(40, 35, 30);
    // v4 地形底色（半透明层次用实色叠加，避开每像素 alpha 混合以保性能）
    var tBoost = abgr(46, 40, 22), tDanger = abgr(52, 26, 24), tGlue = abgr(26, 38, 40), tMed = abgr(26, 44, 30);
    var tBoost2 = abgr(52, 45, 25), tDanger2 = abgr(58, 29, 27), tGlue2 = abgr(29, 43, 45), tMed2 = abgr(29, 49, 34);
    if (!pal) pal = beadPalette();
    // 背景 + 地形 + 障碍（每个逻辑格 -> scale×scale 区块）
    for (var gy = 0; gy < w.gh; gy++) for (var gx = 0; gx < w.gw; gx++) {
      var gidx = idx(w.gw, gx, gy);
      var col = ((gx + gy) & 1) ? bg : bgAlt;
      if (w.terrain) {
        var tv = w.terrain[gidx];
        var alt = (gx + gy) & 1;
        if (tv === TERRAIN.BOOST) col = alt ? tBoost : tBoost2;
        else if (tv === TERRAIN.DANGER) col = alt ? tDanger : tDanger2;
        else if (tv === TERRAIN.GLUE) col = alt ? tGlue : tGlue2;
        else if (tv === TERRAIN.MEDICINE) col = alt ? tMed : tMed2;
      }
      if (w.blocked[gidx]) {
        for (var by = 0; by < scale; by++) for (var bx = 0; bx < scale; bx++) {
          var cc = by === 0 ? rockTop : (by === scale - 1 ? rockLo : rock);
          buf32[(gy * scale + by) * RW + (gx * scale + bx)] = cc;
        }
      } else {
        for (var oy = 0; oy < scale; oy++) for (var ox = 0; ox < scale; ox++)
          buf32[(gy * scale + oy) * RW + (gx * scale + ox)] = col;
      }
    }
    // 珠子：圆内着色，左上高光、右下暗边，圆外留暗缝形成颗粒感
    var r = scale * 0.46, r2 = r * r;
    var c = (scale - 1) / 2;
    for (var fi = 0; fi < w.total; fi++) {
      if (w.php[fi] < 0) continue;
      var lv = Math.min(6, Math.floor(w.php[fi] / (MAX_HP - 1) * 6));
      var pt8 = w.pteam[fi]; var pc = pal[pt8 < 0 ? TEAM_COLORS.length : pt8][lv];
      var ox0 = w.px[fi] * scale, oy0 = w.py[fi] * scale;
      for (var py = 0; py < scale; py++) for (var px = 0; px < scale; px++) {
        var dx = px - c, dy = py - c, d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        var col2 = (dx < 0 && dy < 0) ? pc.hi : ((dx > 0 && dy > 0) ? pc.lo : pc.body);
        buf32[(oy0 + py) * RW + (ox0 + px)] = col2;
      }
    }
  }
  global.LW2 = {
    INF:INF, MAX_HP:MAX_HP, DIR_X:DIR_X, DIR_Y:DIR_Y, MOVE_DIR:MOVE_DIR, NEI8:NEI8,
    FILL_TABLE:FILL_TABLE, TEAM_COLORS:TEAM_COLORS, TEAM_NAMES:TEAM_NAMES, DEFAULT:DEFAULT, MAP_DEFS:MAP_DEFS,
    TERRAIN:TERRAIN, TERRAIN_NAMES:TERRAIN_NAMES, TACTICS:TACTICS,
    idx:idx, inB:inB, clamp:clamp, makeRng:makeRng, fixsqrt:fixsqrt,
    computeCombatParams:computeCombatParams, combatOutcome:combatOutcome, healOutcome:healOutcome,
    terrainHealth:terrainHealth, terrainMoves:terrainMoves, terrainAllowsMove:terrainAllowsMove,
    computeDistanceField:computeDistanceField, gradientAt:gradientAt, vecToDir:vecToDir,
    buildArena:buildArena, buildTerrain:buildTerrain, buildPortals:buildPortals, spawnSpots:spawnSpots, findPassableNear:findPassableNear,
    judgeWinner:judgeWinner, strongholdOutcome:strongholdOutcome, createWorld:createWorld, step:step, renderField:renderField,
    moveCursorToward:moveCursorToward, // 联机服务端追加：驱动非首队玩家光标
    teleport:teleport, checkMilestones:checkMilestones,
    NEUTRAL_TEAM:NEUTRAL_TEAM, AI_LEVELS:AI_LEVELS, AI_PERSONAS:AI_PERSONAS, PORTAL_DEFS:PORTAL_DEFS,
    RENDER_SCALE:RENDER_SCALE, beadPalette:beadPalette, renderBeads:renderBeads, ring:ring, line:line
  };
})(typeof window !== 'undefined' ? window : globalThis);

module.exports = globalThis.LW2;
