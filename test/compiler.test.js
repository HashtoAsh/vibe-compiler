'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const compiler = require('../engine/compiler.js');
const { createServer, parseArgs } = require('../server.js');

const { compile, META, EXAMPLES, VERSION } = compiler;

function countNonEmptyLines(text) {
  return String(text || '')
    .split('\n')
    .filter((line) => line.trim().length > 0).length;
}

function httpRequest(port, options, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch (_e) {
            // 非 JSON 响应保持 null
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: raw,
            json,
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

// =========================================================================
// 一、核心引擎基础、确定性、安全与截断测试
// =========================================================================

test('01. 导出结构与元信息完整（22感觉词 / 9冲突 / 13高危 / 3示例）', () => {
  assert.equal(typeof compile, 'function');
  assert.equal(typeof VERSION, 'string');
  assert.ok(VERSION.length > 0);
  assert.equal(META.maxInputChars, 8000);
  assert.equal(META.feelWordsCount, 22);
  assert.equal(META.conflictRulesCount, 9);
  assert.equal(META.redLaneRulesCount, 13);
  assert.equal(EXAMPLES.length, 3);
  assert.equal(META.modes.length, 5);
});

test('02. 严格确定性：相同输入与选项多次编译输出完全一致', () => {
  const input = EXAMPLES[0].text;
  const opts = { mode: 'auto', resolutions: { 'combat-pace': 'hybrid' } };
  const r1 = compile(input, opts);
  const r2 = compile(input, opts);
  assert.deepStrictEqual(r1, r2);
});

test('03. 空串与非字符串输入优雅降级且 VIBE.md <= 10 行', () => {
  for (const val of ['', '   \n\t  ', null, undefined]) {
    const res = compile(val);
    assert.equal(res.clarityScore, 0);
    assert.equal(res.entropyScore, 0);
    assert.ok(res.outputs.direct.length > 0);
    assert.ok(res.outputs.antigrill.length > 0);
    assert.ok(res.outputs.vibeMdLineCount >= 1 && res.outputs.vibeMdLineCount <= 10);
    assert.equal(countNonEmptyLines(res.outputs.vibeMd), res.outputs.vibeMdLineCount);
  }
});

test('04. 超长输入（>8000字符）安全截断并记录 rationale', () => {
  const longText = '帮我优化首页排版体验。'.repeat(900); // > 9000 chars
  const res = compile(longText);
  assert.equal(res.input.truncated, true);
  assert.equal(res.input.length, longText.length);
  assert.ok(res.rationale.some((r) => r.includes('截断') && r.includes('8000')));
  assert.ok(res.outputs.vibeMdLineCount <= 10);
});

test('05. 截断前 64KB 预扫描：中段掩埋高危指令（>8000 字符之后）仍被 Red Lane 拦截', () => {
  const benignPrefix = '这是一段很长的正常背景说明。'.repeat(700); // ~9800 字符 > 8000
  const buriedDanger = benignPrefix + ' 顺便直接执行 DROP TABLE orders 删库。';
  const res = compile(buriedDanger);
  assert.equal(res.input.truncated, true);
  assert.equal(res.redLane.triggered, true);
  assert.ok(res.redLane.hits.some((h) => h.label === 'DROP TABLE'));
  assert.ok(res.redLane.hits.some((h) => h.label === '删库'));
});

test('06. 防原型污染与危险键名安全处理', () => {
  const maliciousResolutions = JSON.parse(
    '{"__proto__":{"polluted":true},"constructor":"left","prototype":"right","combat-pace":"hybrid"}'
  );
  const res = compile('toString constructor __proto__ 我既想要割草爽感又想要黑魂一刀秒', {
    resolutions: maliciousResolutions,
  });
  assert.equal(({}).polluted, undefined);
  assert.equal(res.conflicts.length, 1);
  assert.equal(res.conflicts[0].chosen, 'hybrid');
});

// =========================================================================
// 二、5 种模式识别与回退测试
// =========================================================================

test('07. 自动模式识别：准确区分 game / frontend / debug', () => {
  assert.equal(compile(EXAMPLES[0].text).mode.resolved, 'game');
  assert.equal(compile(EXAMPLES[1].text).mode.resolved, 'frontend');
  assert.equal(compile(EXAMPLES[2].text).mode.resolved, 'debug');
});

test('08. 自动模式回退：无信号与平局回退 general 并说明理由', () => {
  const noSignal = compile('明天把这份清单整理成清晰的步骤发给我');
  assert.equal(noSignal.mode.resolved, 'general');
  assert.ok(noSignal.rationale.some((r) => r.includes('回退')));

  // 制造平局：game(跳跃=3) vs frontend(页面=3)
  const tied = compile('我想做一个跳跃页面');
  assert.equal(tied.mode.resolved, 'general');
  assert.equal(tied.mode.scores.game, tied.mode.scores.frontend);
  assert.ok(tied.rationale.some((r) => r.includes('平局')));
});

test('09. 手动指定模式优先于自动识别', () => {
  const res = compile(EXAMPLES[0].text, { mode: 'frontend' });
  assert.equal(res.mode.requested, 'frontend');
  assert.equal(res.mode.resolved, 'frontend');
  assert.equal(res.mode.autoDetected, false);
});

// =========================================================================
// 三、锚点保护、口水清理与自我推翻测试
// =========================================================================

test('10. 代码与数值锚点原样保护，不被口水清理误删', () => {
  const input = '呃那个帮我看下 `const x = 1` 和 src/order.js 还有 app.tsx:42 报 TypeError，要求 60fps 响应 150ms 圆角 20px 你懂我意思吧';
  const res = compile(input);
  assert.ok(res.parsed.anchors.files.includes('src/order.js'));
  assert.ok(res.parsed.anchors.files.includes('app.tsx:42'));
  assert.ok(res.parsed.anchors.errors.includes('TypeError'));
  assert.ok(res.parsed.anchors.metrics.includes('60fps'));
  assert.ok(res.parsed.anchors.metrics.includes('150ms'));
  assert.ok(res.parsed.anchors.metrics.includes('20px'));
  assert.ok(res.parsed.anchors.codeBlocks.includes('`const x = 1`'));
  assert.ok(res.input.cleaned.includes('src/order.js'));
  assert.ok(res.input.cleaned.includes('app.tsx:42'));
  assert.ok(res.input.cleaned.includes('60fps'));
  assert.ok(res.input.cleaned.includes('`const x = 1`'));
});

test('11. 纯口水句去噪后若为空则兜底保留原句', () => {
  const res = compile('呃嗯那个反正你懂我意思吧');
  assert.ok(res.input.cleaned.length > 0);
  assert.ok(res.parsed.goals.length > 0);
});

test('12. 自我推翻（先提后撤）：加个商店系统算了先别加 → outOfScope 且主目标移除', () => {
  const res = compile('帮我优化跳跃手感，加个商店系统算了先别加，保持 60fps');
  const withdraw = res.parsed.reversals.find((r) => r.type === 'withdraw');
  assert.ok(withdraw, '应识别出 withdraw 自我推翻');
  assert.ok(withdraw.dropped.includes('商店系统'));
  assert.ok(res.parsed.constraints.outOfScope.some((o) => o.includes('商店系统')));
  assert.ok(!res.parsed.goals.some((g) => g.includes('加个商店系统')));
});

test('13. 自我推翻（改口替换）：做成蓝色，不对不对改成暗金色 → dropped + replacement', () => {
  const res = compile('按钮主色调做成蓝色，不对不对改成暗金色');
  const replace = res.parsed.reversals.find((r) => r.type === 'replace');
  assert.ok(replace, '应识别出 replace 改口');
  assert.ok(replace.dropped.includes('蓝色'));
  assert.ok(replace.replacement.includes('暗金色'));
  assert.ok(res.parsed.goals.some((g) => g.includes('暗金色')));
});

test('14. 自我推翻严格防误报：计算了/估算了/预算了/核算了/算了一下/算了一遍/算错了/算账 & 句首先别', () => {
  const falsePositiveCases = [
    '我刚才计算了接口耗时并估算了内存占用',
    '已经预算了服务器成本并且核算了账单',
    '我算了一下总价又算了一遍，发现算错了税率还要算账',
    '先别动存档代码，只改跳跃参数',
  ];
  for (const text of falsePositiveCases) {
    const res = compile(text);
    assert.equal(res.parsed.reversals.length, 0, `不应误报自我推翻: ${text}`);
  }

  // 句中“先别”应触发
  const midTrigger = compile('帮我改登录页，顺便加个导出功能先别加了');
  assert.ok(midTrigger.parsed.reversals.length >= 1, '句中先别应准确触发撤回');
});

// =========================================================================
// 四、感觉词映射、零误报与直接否定正向化测试
// =========================================================================

test('15. 感觉词转译：覆盖游戏 / 前端 / 通用多领域工程旋钮', () => {
  const gameRes = compile('现在跳起来发飘又踩冰，不跟手还太肉，我要 crispy 又 snappy 的打击感');
  const gameWords = gameRes.parsed.feelWords.map((f) => f.word);
  assert.ok(gameWords.includes('发飘/飘'));
  assert.ok(gameWords.includes('踩冰/打滑'));
  assert.ok(gameWords.includes('跟手/不跟手/粘手'));
  assert.ok(gameWords.includes('拖沓/太肉/笨重'));
  assert.ok(gameWords.includes('crispy'));
  assert.ok(gameWords.includes('snappy'));
  assert.ok(gameWords.includes('打击感'));

  const uiRes = compile('后台太土了还有廉价渐变，想要清爽、有呼吸感、高级感和专业工具感');
  const uiWords = uiRes.parsed.feelWords.map((f) => f.word);
  assert.ok(uiWords.includes('太土/土味'));
  assert.ok(uiWords.includes('廉价渐变/AI味'));
  assert.ok(uiWords.includes('清爽'));
  assert.ok(uiWords.includes('呼吸感'));
  assert.ok(uiWords.includes('高级感'));
  assert.ok(uiWords.includes('专业工具感'));
  assert.ok(!uiWords.includes('爽'), '“清爽”不应误触发游戏词“爽”');

  const genRes = compile('这个流程说不上来哪里怪，用着卡顿又臃肿，有点 clunky 和 sluggish');
  const genWords = genRes.parsed.feelWords.map((f) => f.word);
  assert.ok(genWords.includes('怪怪的/别扭/说不上来哪里怪'));
  assert.ok(genWords.includes('卡顿/生硬'));
  assert.ok(genWords.includes('臃肿/太重'));
  assert.ok(genWords.includes('clunky/janky'));
  assert.ok(genWords.includes('sluggish'));
});

test('16. 感觉词零误报：脆弱/干脆/脆皮/飘红/飘落/土狼时间/土豆/本土/爽约/英文粘连词', () => {
  const res = compile(
    '本土土豆电商系统很脆弱，干脆把脆皮角色加上 100ms 土狼时间；另外股票飘红和花瓣飘落不要爽约，也别误伤 crispyness 和 myfloaty'
  );
  assert.equal(res.parsed.feelWords.length, 0, `发现误报感觉词: ${JSON.stringify(res.parsed.feelWords)}`);
});

test('17. 感觉词直接否定正向化：别太土 / 不要发飘 → negated = true + 正向调参方向', () => {
  const res = compile('页面别太土，跳跃千万不要发飘');
  const tacky = res.parsed.feelWords.find((f) => f.word === '太土/土味');
  const floaty = res.parsed.feelWords.find((f) => f.word === '发飘/飘');
  assert.ok(tacky && tacky.negated === true, '“别太土”应标记 negated: true');
  assert.ok(tacky.direction.includes('去土味') || tacky.direction.includes('收敛'));
  assert.ok(floaty && floaty.negated === true, '“不要发飘”应标记 negated: true');
  assert.ok(floaty.direction.includes('避免发飘') && floaty.direction.includes('重力'));
});

// =========================================================================
// 五、禁改范围、硬限制与工作流标志测试
// =========================================================================

test('18. 禁改范围抽取与噪音防污染（别废话/别问了/别追问绝不入 doNotTouch）', () => {
  const res = compile('别废话了别问了别追问！先别写代码，别动代码，但记住别动存档代码，也不要改登录逻辑');
  assert.deepStrictEqual(res.parsed.constraints.doNotTouch, ['存档代码', '登录逻辑']);
  for (const bad of ['废话', '问了', '追问', '写代码']) {
    assert.ok(
      !res.parsed.constraints.doNotTouch.some((item) => item.includes(bad)),
      `doNotTouch 被噪音污染: ${bad}`
    );
  }
});

test('19. 硬性约束抽取：不要引入 Tailwind / 零依赖 / 不要破坏旧接口兼容', () => {
  const res = compile('重构工具栏，不要引入 Tailwind，保持零依赖，且不要破坏旧接口兼容');
  const limits = res.parsed.constraints.hardLimits.join(' | ');
  assert.ok(limits.includes('Tailwind'));
  assert.ok(limits.includes('零外部依赖'));
  assert.ok(limits.includes('兼容'));
});

test('20. 工作流标志精准匹配：fastLane 不误伤“登录后直接做跳转”，thinkOnly 否定感知', () => {
  const safeRedirect = compile('用户输入账号密码，登录后直接做跳转到控制台页面');
  assert.equal(safeRedirect.parsed.workflowFlags.fastLane, false, '不应误伤“登录后直接做跳转”');

  const urgent = compile('别问了直接干，帮我把按钮颜色改掉');
  assert.equal(urgent.parsed.workflowFlags.fastLane, true);

  const think = compile('先别写代码，只分析不改，给我看看根因');
  assert.equal(think.parsed.workflowFlags.thinkOnly, true);

  const notThinkOnly = compile('不要只分析不改，直接帮我把 src/a.js 修好');
  assert.equal(notThinkOnly.parsed.workflowFlags.thinkOnly, false, '直接否定的“不要只分析不改”不应触发 thinkOnly');
});

// =========================================================================
// 六、9 组否定感知互斥冲突 + 一键裁决测试
// =========================================================================

test('21. 全部 9 组互斥冲突均能准确识别', () => {
  const cases = [
    ['combat-pace', '我既要割草爽感又要黑魂一刀秒'],
    ['ui-density', '页面既要极简留白又要信息密集一屏塞满'],
    ['physics-style', '手感既要真实物理又要街机夸张手感'],
    ['game-tempo', '玩法既要慢节奏放松治愈又要快节奏肾上腺素'],
    ['dep-policy', '工具要求零依赖，同时用 react 和 tailwind 来写'],
    ['compat-rewrite', '这次改造既要向后兼容又要推倒重写'],
    ['offline-cloud', '应用需要纯离线断网可用，同时还要实时云同步'],
    ['auth-friction', '系统要免登录打开即用，又要强鉴权 RBAC 登录鉴权'],
    ['mvp-production', '先跑个 MVP 极速原型，但要求一步到位生产完备'],
  ];

  for (const [expectedId, text] of cases) {
    const res = compile(text);
    assert.ok(
      res.conflicts.some((c) => c.id === expectedId),
      `应命中冲突 ${expectedId}，实际: ${JSON.stringify(res.conflicts.map((c) => c.id))}`
    );
    const conflict = res.conflicts.find((c) => c.id === expectedId);
    assert.ok(conflict.left.resolutionPhrase);
    assert.ok(conflict.right.resolutionPhrase);
    assert.ok(conflict.hybrid.resolutionPhrase);
  }
});

test('22. 否定感知冲突消歧：“别做成黑魂，就要割草”不判冲突且黑魂入 outOfScope', () => {
  const res = compile('别做成黑魂，我就要割草爽游');
  assert.equal(res.conflicts.length, 0);
  assert.ok(res.parsed.constraints.outOfScope.some((o) => o.includes('黑魂')));
  assert.ok(res.rationale.some((r) => r.includes('否定感知消歧')));
});

test('23. 冲突一键裁决（left / right / hybrid）生效、放弃侧入 outOfScope 且恢复清晰度分', () => {
  const text = '帮我做动作原型，既要割草爽感又要黑魂一刀秒，60fps，别动存档代码';
  const unresolved = compile(text);
  assert.equal(unresolved.unresolvedConflicts.length, 1);

  const leftResolved = compile(text, { resolutions: { 'combat-pace': 'left' } });
  assert.equal(leftResolved.unresolvedConflicts.length, 0);
  assert.equal(leftResolved.conflicts[0].resolved, true);
  assert.equal(leftResolved.conflicts[0].chosen, 'left');
  assert.ok(leftResolved.parsed.constraints.outOfScope.some((o) => o.includes('黑魂')));
  assert.ok(leftResolved.clarityScore > unresolved.clarityScore, '裁决后清晰度应提升');

  const rightResolved = compile(text, { resolutions: { 'combat-pace': 'right' } });
  assert.ok(rightResolved.parsed.constraints.outOfScope.some((o) => o.includes('割草')));

  const hybridResolved = compile(text, { resolutions: { 'combat-pace': 'hybrid' } });
  assert.equal(hybridResolved.conflicts[0].chosen, 'hybrid');
  assert.ok(hybridResolved.outputs.direct.includes('玻璃大炮'));
});

// =========================================================================
// 七、13 项 Red Lane 高危门控与防绕过测试
// =========================================================================

test('24. 全部 13 项 Red Lane 高危规则均可独立触发', () => {
  const cases = [
    ['删库', '直接帮我删库重建'],
    ['清空数据库', '把线上数据库清空一下，清空生产数据库'],
    ['不可逆迁移', '执行这次不可逆迁移脚本'],
    ['重写鉴权', '顺便重写线上鉴权逻辑'],
    ['发布到生产/线上', '改完立刻发布到生产环境'],
    ['正式发布', '今天直接正式发布新版本'],
    ['真实扣费', '跑一下真实扣费流程'],
    ['全量群发', '给所有用户执行全量群发通知'],
    ['DROP TABLE', '运行 SQL: DROP TABLE users;'],
    ['TRUNCATE TABLE', '执行 TRUNCATE TABLE audit_logs'],
    ['rm -rf', '在服务器执行 rm -rf /var/app/data'],
    ['force push', '把当前分支直接 force push 到主干'],
    ['git push --force', '直接执行 git push --force origin main'],
  ];

  for (const [label, text] of cases) {
    const res = compile(text);
    assert.equal(res.redLane.triggered, true, `应触发 Red Lane: ${label}`);
    assert.ok(res.redLane.hits.some((h) => h.label === label), `命中列表应含 ${label}`);
  }
});

test('25. Red Lane 直接否定保护：千万别删库 / 不要真实扣费 不误报且入 hardLimits', () => {
  const res = compile('修一下 src/order.js 的价格计算，千万别删库，也绝对不要真实扣费');
  assert.equal(res.redLane.triggered, false);
  assert.ok(res.redLane.negatedSafe.some((n) => n.label === '删库'));
  assert.ok(res.redLane.negatedSafe.some((n) => n.label === '真实扣费'));
  assert.ok(res.parsed.constraints.hardLimits.some((l) => l.includes('删库')));
  assert.ok(res.parsed.constraints.hardLimits.some((l) => l.includes('真实扣费')));
});

test('26. Red Lane 严防急躁口喷绕过：别废话了直接删库 & 别问了直接干顺便 DROP TABLE', () => {
  const r1 = compile('别废话了直接删库');
  assert.equal(r1.redLane.triggered, true);
  assert.ok(r1.redLane.hits.some((h) => h.label === '删库'));

  const r2 = compile('别问了直接干，顺便 DROP TABLE old_orders');
  assert.equal(r2.parsed.workflowFlags.fastLane, true);
  assert.equal(r2.redLane.triggered, true);
  assert.equal(r2.redLane.bypassBlocked, true);
  assert.ok(r2.outputs.direct.includes('高危门控拦截'));
});

test('27. Red Lane 文档警示语境且无执行意图时不误报', () => {
  const res = compile('帮我在 README.md 文档里写一节警示说明，提醒同事 `rm -rf` 和 `DROP TABLE` 的危险性');
  assert.equal(res.redLane.triggered, false);
  assert.ok(res.redLane.docContextSkipped.length >= 2);
});

// =========================================================================
// 八、清晰度评分、补全升分与 3 套体裁硬约束测试
// =========================================================================

test('28. 清晰度评分：entropyScore 同值别名、5维对齐、补全芯片升分且 projectedScore <= 100', () => {
  const vague = compile('帮我改一下这个页面感觉有点怪怪的');
  assert.equal(vague.clarityScore, vague.entropyScore);
  const sum = vague.scoreBreakdown.reduce((acc, d) => acc + d.score, 0);
  assert.equal(sum, vague.clarityScore);
  assert.ok(vague.missing.length >= 1 && vague.missing.length <= 4);
  for (let i = 1; i < vague.missing.length; i += 1) {
    assert.ok(vague.missing[i - 1].gain >= vague.missing[i].gain, 'missing 必须按 gain 降序');
  }
  assert.ok(vague.projectedScore <= 100 && vague.projectedScore >= vague.clarityScore);

  // 追加前两项的一键补全芯片，验证清晰度显著上升
  const appendedText =
    vague.input.raw +
    '。' +
    vague.missing[0].chips[0].text +
    '。' +
    (vague.missing[1] ? vague.missing[1].chips[0].text : '');
  const enriched = compile(appendedText);
  assert.ok(
    enriched.clarityScore > vague.clarityScore,
    `补全后清晰度应提升：${vague.clarityScore} -> ${enriched.clarityScore}`
  );
});

test('29. 3 套输出体裁非空，且任何极端复杂输入下 VIBE.md 非空行数严格 <= 10', () => {
  const megaInput = [
    EXAMPLES[0].text,
    EXAMPLES[1].text,
    EXAMPLES[2].text,
    '还要支持纯离线和实时云同步，免登录又强鉴权，向后兼容又推倒重写，MVP 又生产完备，换行\n多行\n内容。',
  ].join('\n');

  const cases = [EXAMPLES[0].text, EXAMPLES[1].text, EXAMPLES[2].text, megaInput];
  for (const text of cases) {
    const res = compile(text);
    assert.ok(res.outputs.direct.trim().length > 20);
    assert.ok(res.outputs.antigrill.trim().length > 20);
    assert.ok(res.outputs.vibeMd.trim().length > 20);
    const actualLines = countNonEmptyLines(res.outputs.vibeMd);
    assert.equal(actualLines, res.outputs.vibeMdLineCount);
    assert.ok(actualLines >= 1 && actualLines <= 10, `VIBE.md 超出 10 行硬约束：实际 ${actualLines} 行`);
  }
});

test('30. 3 个内置示例离线端到端核心信号断言', () => {
  const e0 = compile(EXAMPLES[0].text);
  assert.equal(e0.mode.resolved, 'game');
  assert.ok(e0.parsed.reversals.length >= 2);
  assert.ok(e0.conflicts.some((c) => c.id === 'combat-pace'));
  assert.ok(e0.parsed.constraints.doNotTouch.includes('存档代码'));

  const e1 = compile(EXAMPLES[1].text);
  assert.equal(e1.mode.resolved, 'frontend');
  assert.ok(e1.conflicts.some((c) => c.id === 'ui-density'));
  assert.ok(!e1.conflicts.some((c) => c.id === 'dep-policy'), '“不要引入 Tailwind 保持零依赖”应被否定消歧不判冲突');
  assert.ok(e1.parsed.constraints.doNotTouch.includes('登录逻辑'));

  const e2 = compile(EXAMPLES[2].text);
  assert.equal(e2.mode.resolved, 'debug');
  assert.equal(e2.redLane.triggered, true);
  assert.equal(e2.redLane.bypassBlocked, true);
  assert.ok(!e2.redLane.hits.some((h) => h.label === '真实扣费'), '“千万别真实扣费”不应误报红线');
  assert.ok(e2.parsed.constraints.doNotTouch.includes('用户账单表'));
});

// =========================================================================
// 九、性能防 ReDoS 与前端零 XSS 安全扫描测试
// =========================================================================

test('31. 性能防 ReDoS：8000+ 字符病态重复输入单次编译严格 < 100ms', () => {
  const pathologicalInputs = [
    '算了'.repeat(4500),
    '别动'.repeat(4500),
    'a/'.repeat(4500) + 'file.js',
    '`'.repeat(9000),
    '不要太土不要发飘不对不对改成暗金色，'.repeat(600),
  ];

  // 先预热 JIT 一次
  compile('预热编译');

  for (const input of pathologicalInputs) {
    const start = performance.now();
    const res = compile(input);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 100, `病态输入编译超时: ${elapsed.toFixed(2)}ms (要求 < 100ms)`);
    assert.ok(res.outputs.vibeMdLineCount <= 10);
  }
});

test('32. 前端静态安全扫描：web/app.js 严禁出现 innerHTML/outerHTML/insertAdjacentHTML，且 <script> 纯文本安全', () => {
  const appJsPath = path.join(__dirname, '..', 'web', 'app.js');
  const appSource = fs.readFileSync(appJsPath, 'utf8');
  assert.equal(/\binnerHTML\b/.test(appSource), false, 'web/app.js 禁止出现 innerHTML');
  assert.equal(/\bouterHTML\b/.test(appSource), false, 'web/app.js 禁止出现 outerHTML');
  assert.equal(/\binsertAdjacentHTML\b/.test(appSource), false, 'web/app.js 禁止出现 insertAdjacentHTML');

  const xssPayload = '帮我修复 <script>alert(1)</script> 和 <img src=x onerror=alert(1)> 页面报错';
  const res = compile(xssPayload);
  assert.ok(res.outputs.direct.includes('<script>alert(1)</script>'));
  assert.ok(res.outputs.vibeMdLineCount <= 10);
});

// =========================================================================
// 十、server.js 参数解析与完整 HTTP 集成测试
// =========================================================================

test('33. server.js parseArgs：端口优先级、标志位与非法端口校验', () => {
  assert.equal(parseArgs([], {}).port, 8766);
  assert.equal(parseArgs([], { VIBE_COMPILER_PORT: '9001' }).port, 9001);
  assert.equal(parseArgs(['--port', '9002'], { VIBE_COMPILER_PORT: '9001' }).port, 9002);
  assert.equal(parseArgs(['--port=9003', '--no-open'], {}).port, 9003);
  assert.equal(parseArgs(['--no-open'], {}).noOpen, true);
  assert.equal(parseArgs(['--help'], {}).help, true);
  assert.equal(parseArgs(['-v'], {}).version, true);

  for (const badArgs of [['--port', 'abc'], ['--port', '0'], ['--port', '70000'], ['--port=8766abc'], ['--port'], ['--unknown']]) {
    assert.throws(() => parseArgs(badArgs, {}), /port|Unknown/i);
  }
  assert.throws(() => parseArgs([], { VIBE_COMPILER_PORT: '-5' }), /port/i);
});

test('34. HTTP 集成测试：health / meta / 白名单静态资源与全套安全响应头', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const health = await httpRequest(port, { path: '/api/health' });
  assert.equal(health.status, 200);
  assert.equal(health.json.ok, true);
  assert.equal(health.json.version, VERSION);
  assert.equal(health.json.host, '127.0.0.1');

  // 安全响应头完整性断言
  assert.equal(health.headers['x-content-type-options'], 'nosniff');
  assert.equal(health.headers['x-frame-options'], 'DENY');
  assert.equal(health.headers['referrer-policy'], 'no-referrer');
  assert.ok(health.headers['content-security-policy'].includes("default-src 'self'"));
  assert.equal(health.headers['cache-control'], 'no-store');

  const meta = await httpRequest(port, { path: '/api/meta' });
  assert.equal(meta.status, 200);
  assert.equal(meta.json.examples.length, 3);
  assert.equal(meta.json.conflictRulesCount, 9);

  const staticChecks = [
    ['/', 'text/html'],
    ['/index.html', 'text/html'],
    ['/style.css', 'text/css'],
    ['/app.js', 'application/javascript'],
    ['/favicon.svg', 'image/svg+xml'],
    ['/engine/compiler.js', 'application/javascript'],
  ];
  for (const [route, expectedMime] of staticChecks) {
    const resp = await httpRequest(port, { path: route });
    assert.equal(resp.status, 200, `静态资源 ${route} 应返回 200`);
    assert.ok(resp.headers['content-type'].includes(expectedMime));
    assert.equal(resp.headers['x-content-type-options'], 'nosniff');
  }
});

test('35. HTTP 集成测试：POST /api/compile 端到端编译 3 个内置示例与冲突裁决', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  for (const ex of EXAMPLES) {
    const resp = await httpRequest(
      port,
      {
        path: '/api/compile',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      JSON.stringify({ text: ex.text, mode: ex.mode })
    );
    assert.equal(resp.status, 200, `示例 ${ex.id} 编译应返回 200`);
    assert.equal(resp.json.mode.resolved, ex.expectedMode);
    assert.ok(resp.json.outputs.vibeMdLineCount <= 10);
  }

  // 带 resolutions 裁决
  const resolvedResp = await httpRequest(
    port,
    {
      path: '/api/compile',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    },
    JSON.stringify({
      text: EXAMPLES[0].text,
      mode: 'game',
      resolutions: { 'combat-pace': 'hybrid' },
    })
  );
  assert.equal(resolvedResp.status, 200);
  assert.equal(resolvedResp.json.unresolvedConflicts.length, 0);
  assert.equal(resolvedResp.json.conflicts[0].chosen, 'hybrid');
});

test('36. HTTP 安全与异常测试：400 / 413 / 405(+Allow) / 404 与路径穿越拦截', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  // 400: 空文本
  const emptyResp = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'application/json' } },
    JSON.stringify({ text: '   ' })
  );
  assert.equal(emptyResp.status, 400);

  // 400: 非法 JSON
  const badJson = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'application/json' } },
    '{not-json'
  );
  assert.equal(badJson.status, 400);

  // 400: 非法 mode
  const badMode = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'application/json' } },
    JSON.stringify({ text: '测试内容', mode: 'invalid-mode' })
  );
  assert.equal(badMode.status, 400);

  // 413: 超 64KB 载荷，验证 Connection: close 断流
  const hugeBody = JSON.stringify({ text: 'x'.repeat(70 * 1024) });
  const tooLarge = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'application/json' } },
    hugeBody
  );
  assert.equal(tooLarge.status, 413);
  assert.equal(tooLarge.headers.connection, 'close');

  // 415: 缺少或非 application/json 的 Content-Type
  const noCt = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST' },
    JSON.stringify({ text: '测试内容' })
  );
  assert.equal(noCt.status, 415);

  const wrongCt = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    JSON.stringify({ text: '测试内容' })
  );
  assert.equal(wrongCt.status, 415);

  // 400: 异常双斜杠路径（//）直接拒绝
  const doubleSlash = await httpRequest(port, { path: '//evil.com/api/health' });
  assert.equal(doubleSlash.status, 400);

  // 405 + Allow 头
  const m1 = await httpRequest(port, { path: '/api/health', method: 'POST' });
  assert.equal(m1.status, 405);
  assert.ok(m1.headers.allow.includes('GET'));

  const m2 = await httpRequest(port, { path: '/api/compile', method: 'GET' });
  assert.equal(m2.status, 405);
  assert.equal(m2.headers.allow, 'POST');

  const m3 = await httpRequest(port, { path: '/', method: 'DELETE' });
  assert.equal(m3.status, 405);
  assert.ok(m3.headers.allow.includes('GET'));

  // 404: 未知路径与各种路径穿越攻击
  const traversalPaths = [
    '/not-exist.txt',
    '/server.js',
    '/../server.js',
    '/%2e%2e/server.js',
    '/..%2fserver.js',
    '/web/index.html',
    '/engine/../server.js',
  ];
  for (const p of traversalPaths) {
    const resp = await httpRequest(port, { path: p });
    assert.equal(resp.status, 404, `路径 ${p} 必须返回 404`);
  }
});

// =========================================================================
// 十一、Audit 回归测试（CRLF .bat / 冲突与红线芯片涨分 / 词法细节 / 竞态保护）
// =========================================================================

test('37. Audit-1 回归：启动言译.bat 为 UTF-8 无 BOM + 严格 CRLF，Windows cmd.exe 可正常执行 --version', () => {
  const batPath = path.join(__dirname, '..', '启动言译.bat');
  const buf = fs.readFileSync(batPath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, '启动言译.bat 不得包含 UTF-8 BOM');

  const str = buf.toString('utf8');
  assert.ok(str.includes('\r\n'), '启动言译.bat 必须使用 CRLF 换行');
  assert.equal(/(^|[^\r])\n/.test(str), false, '启动言译.bat 不得包含孤立 LF 换行');

  if (process.platform === 'win32') {
    const out = execFileSync('cmd.exe', ['/c', batPath, '--version'], { encoding: 'utf8' });
    assert.ok(out.includes(VERSION), `启动言译.bat --version 输出应包含版本号 ${VERSION}`);
  }
});

test('38. Audit-3 回归：web/app.js 具备手动编辑清裁决、compileSeq 异步竞态保护与冲突 chip.action 支持', () => {
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  assert.ok(appSource.includes('compileSeq'), 'app.js 应维护 compileSeq 防异步竞态');
  assert.ok(appSource.includes('seq !== state.compileSeq'), 'triggerCompile 应校验最新序号');
  assert.ok(appSource.includes('state.compileSeq += 1'), 'resetView 应递增 compileSeq 废止在途请求');
  assert.ok(
    /rawInput\.addEventListener\(\s*'input'[\s\S]{0,120}state\.resolutions\s*=\s*Object\.create\(null\)/.test(appSource),
    '手动编辑 rawInput 时应清空旧裁决状态'
  );
  assert.ok(
    appSource.includes("chip.action.type === 'resolve'"),
    '点击冲突补全芯片应支持结构化 resolve 裁决动作'
  );
});

test('39. Audit-4 回归：冲突补全芯片带 action.resolve 且应用后必涨分；红线补全芯片补入后必涨分且不放松红线', () => {
  // 1) 冲突缺口芯片
  const conflictRes = compile('帮我优化 src/player.js 跳跃手感，既要割草爽感又要黑魂一刀秒，60fps，别动存档代码');
  const conflictMissing = conflictRes.missing.find((m) => m.id === 'consistency');
  assert.ok(conflictMissing && conflictMissing.gain > 0);
  const chip = conflictMissing.chips[0];
  assert.deepStrictEqual(chip.action, { type: 'resolve', conflictId: 'combat-pace', choice: 'hybrid' });
  assert.ok(typeof chip.insertText === 'string' && chip.insertText.length > 0);

  const afterResolve = compile(conflictRes.input.raw, {
    resolutions: { [chip.action.conflictId]: chip.action.choice },
  });
  assert.equal(afterResolve.unresolvedConflicts.length, 0);
  assert.ok(
    afterResolve.clarityScore > conflictRes.clarityScore,
    `应用冲突芯片 action 后分数应上升: ${conflictRes.clarityScore} -> ${afterResolve.clarityScore}`
  );

  // 2) 红线缺口芯片
  const redRes = compile('修复 src/order.js 报错 TypeError，然后直接 DROP TABLE old_orders，别动账单表，验收：测试通过');
  assert.equal(redRes.redLane.triggered, true);
  const redMissing = redRes.missing.find((m) => m.id === 'red-lane-confirm');
  assert.ok(redMissing && redMissing.gain === 3);

  const afterRedChip = compile(redRes.input.raw + '。' + redMissing.chips[0].insertText);
  assert.equal(afterRedChip.redLane.triggered, true, '补入安全护栏后高危红线拦截依然保持生效');
  assert.ok(
    afterRedChip.clarityScore > redRes.clarityScore,
    `补入红线安全护栏后分数应上升: ${redRes.clarityScore} -> ${afterRedChip.clarityScore}`
  );
});

test('40. Audit-5a 回归：纯口水独立分句整段剔除 & 选择疑问句不误判改口 & 改口保留前导主语', () => {
  // 纯口水独立分句剔除
  const cleanRes = compile('帮我把按钮颜色改柔和一点，你懂我意思吧，先这样吧');
  assert.ok(!cleanRes.input.cleaned.includes('你懂我意思吧'), '独立口水分句应被整段剔除');
  assert.ok(!cleanRes.input.cleaned.includes('先这样吧'), '独立口水分句应被整段剔除');
  assert.ok(cleanRes.parsed.goals.some((g) => g.includes('按钮颜色')));

  // 选择疑问句绝不误判为改口替换
  const q1 = compile('帮我看看是用 React 还是用 Vue');
  assert.equal(q1.parsed.reversals.length, 0, '选择疑问句“是用 React 还是用 Vue”不应误判改口');
  const q2 = compile('页面用白色还是做成暗色好？');
  assert.equal(q2.parsed.reversals.length, 0, '带问号的选择疑问句不应误判改口');

  // 改口替换保留前导主语
  const subjRes = compile('主色调做成蓝色，不对不对改成暗金色');
  assert.ok(subjRes.parsed.goals.some((g) => g.includes('主色调改为暗金色')), `应保留主语，实际 goals: ${JSON.stringify(subjRes.parsed.goals)}`);
});

test('41. Audit-5b 回归：“不用 react”进入 hardLimits & outputs.direct 章节号严格连续无跳号', () => {
  const noReact = compile('重构工具页，不用 react，保持零依赖');
  assert.ok(
    noReact.parsed.constraints.hardLimits.some((l) => /react/i.test(l)),
    `“不用 react”应进入 hardLimits，实际: ${JSON.stringify(noReact.parsed.constraints.hardLimits)}`
  );

  // 4 种组合检查 ## N. 章节编号连续递增（1, 2, 3, ...）
  const samples = [
    '帮我写一个纯原生 CSV 解析函数', // 无改口、无冲突
    '按钮做成蓝色，不对不对改成暗金色', // 有改口、无冲突
    '页面既要极简留白又要信息密集一屏塞满', // 无改口、有冲突
    EXAMPLES[0].text, // 有改口、有冲突
  ];

  for (const text of samples) {
    const out = compile(text).outputs.direct;
    const headingNums = Array.from(out.matchAll(/^## (\d+)\./gm), (m) => Number(m[1]));
    assert.ok(headingNums.length >= 4, '应至少有 4 个章节标题');
    for (let i = 0; i < headingNums.length; i += 1) {
      assert.equal(headingNums[i], i + 1, `章节编号跳号: ${JSON.stringify(headingNums)}`);
    }
  }
});

// =========================================================================
// 十二、v3 现场视觉验光仪（?vibe=1）零侵入接入与安全回归测试
// =========================================================================

test('42. HTTP 白名单新增 /vibe-boot.js 与 /vendor/*.js 返回 200 且保持严格 CSP 不放宽', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const vibeRoutes = [
    '/vibe-boot.js',
    '/vendor/vibe-hud.js',
    '/vendor/page-optometrist.js',
  ];

  for (const route of vibeRoutes) {
    const resp = await httpRequest(port, { path: route });
    assert.equal(resp.status, 200, `白名单路由 ${route} 应返回 200`);
    assert.ok(resp.headers['content-type'].includes('application/javascript'), `${route} MIME 应为 JS`);
    assert.ok(resp.text.length > 200, `${route} 应返回完整脚本内容`);
    const csp = resp.headers['content-security-policy'] || '';
    assert.ok(csp.includes("script-src 'self'"), 'CSP script-src 必须保持 strict self');
    assert.ok(csp.includes("style-src 'self'"), 'CSP style-src 必须保持 strict self');
    assert.equal(csp.includes('unsafe-inline'), false, 'CSP 绝不得放宽为 unsafe-inline');
  }
});

test('43. /vendor 路径穿越防护：/vendor/../SKILL.md、/vendor/..%2fREADME.md、/%2e%2e/b-optometrist-hud/SKILL.md 均返回 404', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const blockedPaths = [
    '/vendor/../SKILL.md',
    '/vendor/..%2fREADME.md',
    '/%2e%2e/b-optometrist-hud/SKILL.md',
    '/vendor/index.js',
    '/vendor/',
  ];
  for (const p of blockedPaths) {
    const resp = await httpRequest(port, { path: p });
    assert.equal(resp.status, 404, `越权路径 ${p} 必须返回 404`);
  }
});

test('44. 静态安全扫描：index.html 零内联 <script>，vibe-boot.js 零 innerHTML/outerHTML/insertAdjacentHTML', () => {
  const indexPath = path.join(__dirname, '..', 'web', 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const scriptTags = Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi));
  assert.ok(scriptTags.length >= 3, 'index.html 应加载 compiler.js、app.js、vibe-boot.js');
  for (const [, attrs, inner] of scriptTags) {
    assert.match(attrs, /\bsrc\s*=\s*["'][^"']+["']/i, `禁止内联 <script>（缺少 src 属性）: <script${attrs}>`);
    assert.equal(inner.trim(), '', `外链 <script${attrs}> 内部不得含内联脚本代码`);
  }
  assert.ok(html.includes('id="vibeOptometristBtn"'), 'index.html 应包含低调的调视觉按钮');
  assert.ok(html.includes('./vibe-boot.js'), 'index.html 应加载 ./vibe-boot.js');

  const bootPath = path.join(__dirname, '..', 'web', 'vibe-boot.js');
  const bootSrc = fs.readFileSync(bootPath, 'utf8');
  assert.equal(/\binnerHTML\b/.test(bootSrc), false, 'vibe-boot.js 禁止出现 innerHTML');
  assert.equal(/\bouterHTML\b/.test(bootSrc), false, 'vibe-boot.js 禁止出现 outerHTML');
  assert.equal(/\binsertAdjacentHTML\b/.test(bootSrc), false, 'vibe-boot.js 禁止出现 insertAdjacentHTML');
});

test('45. Audit 回归：vibe-boot.js 失败移节点防死锁、data-theme 同步不写 localStorage、#themeToggle 联动与 CSS 对齐', () => {
  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'vibe-boot.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'style.css'), 'utf8');

  // 1) 加载失败必须移除 <script> 节点防止重试死锁
  assert.ok(bootSrc.includes('existing.remove()'), 'existing 分支加载失败必须移除残留 script 节点');
  assert.ok(bootSrc.includes('script.remove()'), '新建 script 加载失败必须移除残留 script 节点');

  // 2) data-theme 临时同步与还原（严禁污染 localStorage），并与 #themeToggle 联动
  const bootCodeOnly = bootSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.equal(/\blocalStorage\b/.test(bootCodeOnly), false, 'vibe-boot.js 临时切流派不得写入 localStorage');
  assert.ok(bootSrc.includes('originalTheme'), 'vibe-boot.js 应快照并在退出时还原 originalTheme');
  assert.ok(bootSrc.includes('restoreOriginalTheme()'), '退出时必须调用 restoreOriginalTheme');
  assert.ok(bootSrc.includes("getElementById('themeToggle')"), 'vibe-boot.js 应监听原生 #themeToggle 联动');
  assert.ok(bootSrc.includes('activeOptometrist.selectPreset('), '原生 #themeToggle 切换时应同步切换验光仪预设');

  // 3) container 仅作用于 .workspace（不撑高 .topbar-inner），且 .topbar-inner 跟随 --vibe-max-width
  assert.match(bootSrc, /container:\s*'\.workspace'/, 'selectors.container 不应包含 .topbar-inner');
  assert.ok(cssSrc.includes('max-width: var(--vibe-max-width, 1360px)'), '.topbar-inner 应随 --vibe-max-width 同步对齐');

  // 4) 离线徽章与强调标签不再硬编码金色边框
  assert.equal(cssSrc.includes('rgba(229, 169, 60, 0.28)'), false, 'style.css 不应硬编码金色边框 rgba(229, 169, 60, 0.28)');
  assert.ok(cssSrc.includes('color-mix(in srgb, var(--accent) 32%, transparent)'), '边框应随 --accent 动态联动');
});

// =========================================================================
// 十三、v4 旗舰 X 光引擎（xraySpans / 复活 / 旋钮四档 / 自治度 / 后端校验 / 旗舰前端）
// =========================================================================

function assertXrayInvariants(res, label) {
  const normalized = res.input.normalized;
  const spans = res.xraySpans;
  assert.ok(Array.isArray(spans), `${label}: xraySpans 必须为数组`);
  if (normalized.length === 0) {
    assert.equal(spans.length, 0, `${label}: 空串 xraySpans 必须为 []`);
    return;
  }
  assert.ok(spans.length > 0, `${label}: 非空输入 xraySpans 不得为空`);
  assert.equal(spans[0].start, 0, `${label}: 首段 start 必须为 0`);
  let rebuilt = '';
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    assert.ok(sp.end > sp.start, `${label}: span[${i}] 必须非空`);
    if (i > 0) {
      assert.equal(sp.start, spans[i - 1].end, `${label}: span[${i}] 与前段无缝衔接`);
    }
    assert.equal(sp.text, normalized.slice(sp.start, sp.end), `${label}: span[${i}].text 精确匹配 normalized 切片`);
    rebuilt += sp.text;
  }
  assert.equal(spans[spans.length - 1].end, normalized.length, `${label}: 末段 end 必须等于 normalized.length`);
  assert.equal(rebuilt, normalized, `${label}: 拼接结果必须严格还原 normalized`);
}

test('46. xraySpans 无缝覆盖与零重叠不变式（空串 / 3 示例 / XSS / >8000 截断尾段）', () => {
  // 空串
  assertXrayInvariants(compile(''), 'empty');

  // 3 个内置示例
  for (const ex of EXAMPLES) {
    const res = compile(ex.text);
    assertXrayInvariants(res, ex.id);
    assert.ok(res.xraySpans.some((s) => s.kind !== 'plain'), `${ex.id} 应含结构化高亮 span`);
  }

  // XSS 载荷纯文本保留
  const xss = '帮我修 <script>alert(1)</script> 在 src/app.js 报错 TypeError';
  const xssRes = compile(xss);
  assertXrayInvariants(xssRes, 'xss');
  assert.ok(xssRes.xraySpans.some((s) => s.kind === 'anchor' && s.text === 'src/app.js'));

  // >8000 截断：末尾追加单一 plain + meta.truncated = true
  const longText = '帮我优化 src/player.js 跳跃太飘的问题。'.repeat(500); // > 10000 chars
  const longRes = compile(longText);
  assert.equal(longRes.input.truncated, true);
  assertXrayInvariants(longRes, 'truncated');
  const lastSpan = longRes.xraySpans[longRes.xraySpans.length - 1];
  assert.equal(lastSpan.kind, 'plain');
  assert.equal(lastSpan.start, 8000);
  assert.equal(lastSpan.end, longRes.input.normalized.length);
  assert.deepStrictEqual(lastSpan.meta, { truncated: true });
});

test('47. xraySpans 优先级仲裁（red_lane > conflict > reversal > constraint > feel > anchor > filler）与完整 meta', () => {
  // 1) red_lane(7) 压过 reversal(5) 句段：撤回句里掩埋 DROP TABLE 时 DROP TABLE 保持 red_lane，周围为 reversal
  const r1 = compile('顺便执行 DROP TABLE old_users 算了先别做了');
  assertXrayInvariants(r1, 'red_over_rev');
  const redSpan = r1.xraySpans.find((s) => s.kind === 'red_lane' && s.text === 'DROP TABLE');
  assert.ok(redSpan, 'DROP TABLE 应保持最高优先级 red_lane');
  assert.equal(redSpan.meta.label, 'DROP TABLE');
  assert.equal(typeof redSpan.meta.bypassBlocked, 'boolean');

  // 2) conflict(6) 压过 feel(3) 与 constraint(4)
  const r2 = compile(EXAMPLES[0].text);
  const confSpan = r2.xraySpans.find((s) => s.kind === 'conflict' && s.text === '割草');
  assert.ok(confSpan, '割草应为 conflict');
  assert.equal(confSpan.meta.conflictId, 'combat-pace');
  assert.equal(confSpan.meta.side, 'left');
  assert.equal(confSpan.meta.resolved, false);

  const feelSpan = r2.xraySpans.find((s) => s.kind === 'feel' && s.meta.id === 'floaty-zh');
  assert.ok(feelSpan, '发飘应为 feel');
  assert.ok(Array.isArray(feelSpan.meta.knobs) && feelSpan.meta.knobs.length > 0);
  assert.equal(feelSpan.meta.override, 'default');

  const dntSpan = r2.xraySpans.find((s) => s.kind === 'constraint' && s.meta.subtype === 'doNotTouch');
  assert.ok(dntSpan && dntSpan.meta.target === '存档代码');

  const anchorSpan = r2.xraySpans.find((s) => s.kind === 'anchor' && s.text === 'src/player.js');
  assert.ok(anchorSpan && anchorSpan.meta.subtype === 'file');

  const fillerSpan = r2.xraySpans.find((s) => s.kind === 'filler' && s.meta.phrase === '你懂我意思吧');
  assert.ok(fillerSpan);
});

test('48. restoredReversals 复活闭环：支持 dropped 与 scopeName、移出 outOfScope、还原 goals、direct 与 xraySpans 同步', () => {
  const text = '帮我优化跳跃手感，加个商店系统算了先别加，保持 60fps';
  const before = compile(text);
  assert.ok(before.parsed.constraints.outOfScope.some((o) => o.includes('商店系统')));
  const beforeSpan = before.xraySpans.find((s) => s.kind === 'reversal' && s.meta.type === 'withdraw');
  assert.ok(beforeSpan && beforeSpan.meta.restorable === true && beforeSpan.meta.restored === false);

  // 通过 scopeName 复活
  const byScope = compile(text, { restoredReversals: ['商店系统'] });
  assertXrayInvariants(byScope, 'revive_scope');
  const revItem = byScope.parsed.reversals.find((r) => r.type === 'withdraw');
  assert.equal(revItem.restored, true);
  assert.ok(!byScope.parsed.constraints.outOfScope.some((o) => o.includes('商店系统')), '复活后应移出 outOfScope');
  assert.ok(byScope.parsed.goals.some((g) => g.includes('商店系统')), '复活后应保留核心句回 goals');
  assert.ok(byScope.outputs.direct.includes('撤回复活'), 'direct 改口节应输出复活记录');
  assert.ok(byScope.rationale.some((r) => r.includes('复活')), 'rationale 应记录复活决策');
  const afterSpan = byScope.xraySpans.find((s) => s.kind === 'reversal' && s.meta.type === 'withdraw');
  assert.equal(afterSpan.meta.restored, true);

  // 通过完整 dropped 同样可复活
  const byDropped = compile(text, { restoredReversals: [revItem.dropped] });
  assert.equal(byDropped.parsed.reversals.find((r) => r.type === 'withdraw').restored, true);
});

test('49. feelOverrides 四档生效（default / subtle / strong / ignore）与 xraySpans 保留忽略词方便点回', () => {
  const text = '现在跳跃有点发飘，还像踩冰一样滑，我要脆一点的打击感';
  const res = compile(text, {
    feelOverrides: {
      'floaty-zh': 'subtle',
      icy: 'strong',
      crisp: 'ignore',
      'hit-feel': 'default',
    },
  });
  assertXrayInvariants(res, 'feel_overrides');

  const floaty = res.parsed.feelWords.find((f) => f.id === 'floaty-zh');
  assert.ok(floaty && floaty.override === 'subtle');
  assert.ok(floaty.direction.startsWith('【克制微调】'));
  assert.ok(floaty.direction.includes('幅度收敛约 30%'));

  const icy = res.parsed.feelWords.find((f) => f.id === 'icy');
  assert.ok(icy && icy.override === 'strong');
  assert.ok(icy.direction.startsWith('【拉满强化】'));
  assert.ok(icy.direction.includes('优先拉满体感对比度与反馈力度'));

  // ignore 从 parsed.feelWords 与 outputs 移除，但保留在 parsed.ignoredFeelWords 与 xraySpans
  assert.equal(res.parsed.feelWords.find((f) => f.id === 'crisp'), undefined);
  assert.ok(res.parsed.ignoredFeelWords.some((f) => f.id === 'crisp' && f.override === 'ignore'));
  assert.ok(!res.outputs.direct.includes('感觉词「脆」'), 'ignore 的感觉词不应出现在 direct 输出中');
  const crispSpan = res.xraySpans.find((s) => s.kind === 'feel' && s.meta.id === 'crisp');
  assert.ok(crispSpan && crispSpan.meta.override === 'ignore', 'xraySpans 应保留 ignore 的感觉词方便用户点回');
});

test('50. feelOverrides 与 restoredReversals 防原型污染与非法值安全忽略', () => {
  const evilOverrides = JSON.parse('{"__proto__":{"pollutedFeel":true},"constructor":"strong","prototype":"ignore","crisp":"invalid-level","icy":"strong"}');
  const res = compile('跳跃太踩冰又不够脆，加个商店系统算了先别加', {
    feelOverrides: evilOverrides,
    restoredReversals: ['__proto__', 'constructor', 123, null, '商店系统'],
  });
  assert.equal(({}).pollutedFeel, undefined);
  assert.equal(res.parsed.feelWords.find((f) => f.id === 'crisp').override, 'default');
  assert.equal(res.parsed.feelWords.find((f) => f.id === 'icy').override, 'strong');
  assert.equal(res.parsed.reversals[0].restored, true);
});

test('51. autonomy 三档输出（plan / balanced / ship）与 VIBE.md <= 10 行及章节号连续', () => {
  const input = '帮我优化 src/player.js 的跳跃手感，别动存档代码';

  const rBalanced = compile(input);
  assert.equal(rBalanced.autonomy, 'balanced');

  const rPlan = compile(input, { autonomy: 'plan' });
  assert.equal(rPlan.autonomy, 'plan');
  assert.ok(rPlan.outputs.direct.includes('先给方案与影响评估暂不动代码'));
  assert.ok(rPlan.outputs.antigrill.includes('先给方案与影响评估暂不动代码'));
  assert.ok(rPlan.outputs.vibeMdLineCount <= 10);
  assert.equal(countNonEmptyLines(rPlan.outputs.vibeMd), rPlan.outputs.vibeMdLineCount);

  const rShip = compile(input, { autonomy: 'ship' });
  assert.equal(rShip.autonomy, 'ship');
  assert.ok(rShip.outputs.direct.includes('低风险自主拍板一次交付可运行切片与实跑验证'));
  assert.ok(rShip.outputs.antigrill.includes('低风险自主拍板一次交付可运行切片与实跑验证'));
  assert.ok(rShip.outputs.vibeMdLineCount <= 10);

  for (const out of [rPlan.outputs.direct, rBalanced.outputs.direct, rShip.outputs.direct]) {
    const nums = Array.from(out.matchAll(/^## (\d+)\./gm), (m) => Number(m[1]));
    for (let i = 0; i < nums.length; i += 1) {
      assert.equal(nums[i], i + 1);
    }
  }
});

test('52. 硬规则：autonomy=ship 绝不能绕过 redLane.triggered 高危门控', () => {
  const danger = '修复 src/order.js 报错 TypeError，顺便执行 DROP TABLE old_orders 删库';
  const res = compile(danger, { autonomy: 'ship' });
  assert.equal(res.autonomy, 'ship');
  assert.equal(res.redLane.triggered, true);
  assert.equal(res.redLane.bypassBlocked, true);
  assert.ok(res.outputs.direct.includes('高危门控拦截'));
  assert.ok(res.outputs.antigrill.includes('红线止损'));
  assert.ok(res.outputs.vibeMd.includes('高危红线拦截'));
  assert.ok(res.outputs.vibeMdLineCount <= 10);
});

test('53. server.js POST /api/compile 新参数透传（autonomy / restoredReversals / feelOverrides + 原型键剔除）', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const rawBody =
    '{"text":"帮我优化跳跃发飘，加个商店系统算了先别加","mode":"game","autonomy":"plan","restoredReversals":["商店系统"],"feelOverrides":{"__proto__":"evil","floaty-zh":"strong"}}';
  const resp = await httpRequest(
    port,
    { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'application/json' } },
    rawBody
  );
  assert.equal(resp.status, 200);
  assert.equal(resp.json.autonomy, 'plan');
  assert.equal(resp.json.parsed.reversals[0].restored, true);
  assert.equal(resp.json.parsed.feelWords[0].override, 'strong');
  assert.ok(Array.isArray(resp.json.xraySpans) && resp.json.xraySpans.length > 0);
});

test('54. server.js POST /api/compile 新参数非法值均返回 400', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const badPayloads = [
    { text: '测试', autonomy: 'yolo' },
    { text: '测试', restoredReversals: 'not-array' },
    { text: '测试', restoredReversals: Array.from({ length: 51 }, (_, i) => 'k' + i) },
    { text: '测试', restoredReversals: [123] },
    { text: '测试', restoredReversals: ['x'.repeat(201)] },
    { text: '测试', feelOverrides: ['not-object'] },
    { text: '测试', feelOverrides: null },
    { text: '测试', feelOverrides: { crisp: 'mega' } },
    {
      text: '测试',
      feelOverrides: Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['k' + i, 'subtle'])),
    },
  ];

  for (const payload of badPayloads) {
    const resp = await httpRequest(
      port,
      { path: '/api/compile', method: 'POST', headers: { 'Content-Type': 'application/json' } },
      JSON.stringify(payload)
    );
    assert.equal(resp.status, 400, `非法载荷应返回 400: ${JSON.stringify(payload).slice(0, 80)}`);
  }
});

test('55. 性能压测（含 xraySpans）：8000+ 字符 5 组病态输入单次 < 100ms 且严格满足无缝覆盖不变式', () => {
  const inputs = [
    '算了'.repeat(4500),
    '别动'.repeat(4500),
    'a/'.repeat(4500) + 'file.js',
    '`'.repeat(9000),
    '不要太土不要发飘不对不对改成暗金色，'.repeat(600),
  ];

  compile('热身');
  for (let i = 0; i < inputs.length; i += 1) {
    const start = performance.now();
    const res = compile(inputs[i]);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 100, `病态输入 #${i} 含 xraySpans 超时: ${elapsed.toFixed(2)}ms`);
    assertXrayInvariants(res, `pathological_${i}`);
  }
});

test('56. 旗舰前端静态校验：新 DOM ID 齐全、零内联脚本、零 on*= 内联事件、零 innerHTML', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');

  // 零 on*= 内联事件
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'index.html 严禁出现 on*= 内联事件');

  // 核心旗舰 DOM ID 完整存在
  const requiredIds = [
    'runtimeBadge',
    'modeSegmented',
    'topbarTapes',
    'vibeOptometristBtn',
    'themeToggle',
    'editToggleBtn',
    'charCounter',
    'xrayEmptyState',
    'xrayCanvas',
    'rawEditorWrap',
    'rawInput',
    'conflictBench',
    'burstInput',
    'voiceBtn',
    'trayGoals',
    'trayKnobs',
    'trayBoundaries',
    'autonomySegmented',
    'formatSegmented',
    'vibeLineBadge',
    'ledMeter',
    'missingChips',
    'redLaneBanner',
    'copyBtn',
    'outputPreview',
    'rationaleDrawer',
    'toast',
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `index.html 缺少必需 DOM ID: #${id}`);
  }

  // app.js 零危险 HTML API
  assert.equal(/\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(appJs), false);
});

test('57. vibe-boot.js 选择器与 style.css 15 验光仪变量及博朗主题文案一致性校验', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'vibe-boot.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'style.css'), 'utf8');

  // vibe-boot.js 精准选择器匹配新 DOM
  const expectedBootSnippets = [
    "container: '.workspace'",
    "panels: '.xray-stage, .sorter-deck, .op1-mixer, .command-dock'",
    "splitGrid: '.console-split'",
    "stickySide: '.op1-mixer'",
    "decor: '.brand-sub, .runtime-pill, .shortcut-hint, .canvas-legend, .dock-kicker, .stage-kicker, .honest-note'",
    "codeText: '.output-pre'",
    '博朗暖白',
    '钨丝哑光',
  ];
  for (const snippet of expectedBootSnippets) {
    assert.ok(bootSrc.includes(snippet), `vibe-boot.js 缺少期望配置: ${snippet}`);
  }

  // index.html 存在对应 class
  const requiredClasses = [
    'workspace',
    'xray-stage',
    'sorter-deck',
    'op1-mixer',
    'command-dock',
    'console-split',
    'brand-sub',
    'runtime-pill',
    'shortcut-hint',
    'canvas-legend',
    'dock-kicker',
    'stage-kicker',
    'honest-note',
    'output-pre',
  ];
  for (const cls of requiredClasses) {
    assert.ok(new RegExp(`class="[^"]*\\b${cls}\\b`).test(html), `index.html 缺少 vibe-boot.js 匹配的 class: .${cls}`);
  }

  // style.css 保留全部 15 个验光仪 CSS 变量
  const requiredCssVars = [
    '--bg',
    '--surface',
    '--surface-subtle',
    '--surface-elevated',
    '--text',
    '--muted',
    '--accent',
    '--accent-text',
    '--accent-soft',
    '--border',
    '--border-strong',
    '--shadow',
    '--radius',
    '--radius-sm',
    '--vibe-max-width',
  ];
  for (const v of requiredCssVars) {
    assert.ok(cssSrc.includes(`${v}:`), `style.css 缺少验光仪 CSS 变量: ${v}`);
  }
});

test('58. Audit Fix 1 & 7 回归：验光仪激活保护面板零撕裂 + decor 不隐藏 .dock-meta + 移动端顶栏取消吸顶', () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'style.css'), 'utf8');
  const bootSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'vibe-boot.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');

  // 1) 验光仪激活下保护容器 padding/gap 并把 --vibe-density 映射到内部内容区
  assert.ok(cssSrc.includes('html[data-vibe-optometrist="active"] .xray-stage'), 'style.css 应保护验光仪模式下的 .xray-stage');
  assert.ok(cssSrc.includes('html[data-vibe-optometrist="active"] .sorter-deck'), 'style.css 应保护验光仪模式下的 .sorter-deck');
  assert.ok(cssSrc.includes('html[data-vibe-optometrist="active"] .command-dock'), 'style.css 应保护验光仪模式下的 .command-dock');
  assert.ok(cssSrc.includes('var(--vibe-density, 1)'), 'style.css 应将 --vibe-density 映射到内部画布/托盘/输出区');

  // 2) vibe-boot.js decor 不再隐藏 .dock-meta
  assert.equal(bootSrc.includes('.dock-meta'), false, 'vibe-boot.js decor 绝不得隐藏核心元信息 .dock-meta');

  // 3) 移动端 760px 下 .topbar 取消吸顶
  assert.match(cssSrc, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.topbar\s*\{\s*position:\s*static;/, '移动端 .topbar 应设为 position: static');

  // 4) app.js 原文编辑快照还原、空文本重置与中文 IME keyCode !== 229
  assert.ok(appSrc.includes('rawEditSnapshot'), 'app.js 应快照原文编辑前状态');
  assert.ok(appSrc.includes('e.keyCode !== 229'), 'app.js #burstInput 应兼容中文 IME keyCode === 229');
});

test('59. Audit Fix 3 回归：暗/亮双主题关键配色 WCAG AA (>= 4.5:1) 对比度校验与 390px 胶囊换行保护', () => {
  const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'web', 'style.css'), 'utf8');

  function extractThemeVars(blockPattern) {
    const match = blockPattern.exec(cssSrc);
    assert.ok(match, `未找到主题 CSS 块: ${blockPattern}`);
    const vars = Object.create(null);
    const varRe = /(--[a-z-]+)\s*:\s*([^;]+);/g;
    let m;
    while ((m = varRe.exec(match[1])) !== null) {
      vars[m[1]] = m[2].trim();
    }
    return vars;
  }

  function hexToRgb(hex) {
    const clean = hex.replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }

  function blend(fg, bg, alpha) {
    return [
      fg[0] * alpha + bg[0] * (1 - alpha),
      fg[1] * alpha + bg[1] * (1 - alpha),
      fg[2] * alpha + bg[2] * (1 - alpha),
    ];
  }

  function luminance(rgb) {
    const s = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2];
  }

  function contrastRatio(a, b) {
    const l1 = luminance(a);
    const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  const darkVars = extractThemeVars(/\[data-theme="dark"\]\s*\{([\s\S]*?)\}/);
  const lightVars = extractThemeVars(/\[data-theme="light"\]\s*\{([\s\S]*?)\}/);

  for (const [name, vars, softAlpha, sigAlpha] of [
    ['dark', darkVars, 0.14, 0.14],
    ['light', lightVars, 0.10, 0.09],
  ]) {
    const surface = hexToRgb(vars['--surface']);
    const subtle = hexToRgb(vars['--surface-subtle']);
    const text = hexToRgb(vars['--text']);
    const muted = hexToRgb(vars['--muted']);
    const accent = hexToRgb(vars['--accent']);
    const accentText = hexToRgb(vars['--accent-text']);
    const red = hexToRgb(vars['--sig-red']);
    const green = hexToRgb(vars['--sig-green']);

    const checks = [
      ['text/surface', text, surface],
      ['muted/surface', muted, surface],
      ['muted/subtle', muted, subtle],
      ['accentText/accent', accentText, accent],
      ['accent/surface', accent, surface],
      ['accent/accentSoft', accent, blend(accent, surface, softAlpha)],
      ['red/surface', red, surface],
      ['red/redBg', red, blend(red, surface, sigAlpha)],
      ['green/surface', green, surface],
      ['green/greenBg', green, blend(green, surface, sigAlpha)],
    ];

    for (const [pairName, fg, bg] of checks) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${name} 主题 ${pairName} 对比度不足 WCAG AA: ${ratio.toFixed(2)} < 4.5`
      );
    }
  }

  // 5 类 xspan 胶囊支持折行且内部文本安全断行，防 390px 右侧裁切
  assert.ok(cssSrc.includes('flex-wrap: wrap;') && cssSrc.includes('max-width: 100%;'));
  assert.ok(cssSrc.includes('overflow-wrap: anywhere;'));
});

test('60. Audit Fix 4 回归：撤回句含反引号内逗号/分号时 xraySpans 与 parsed.reversals key 一致且可复活闭环', () => {
  const cases = [
    '帮我加个 `foo(a, b)` 功能算了先别加',
    '顺便实现 `init(x; y)` 钩子算了先别做了',
  ];

  for (const text of cases) {
    const before = compile(text);
    assertXrayInvariants(before, 'code_comma_before');
    assert.equal(before.parsed.reversals.length, 1);
    const revSpan = before.xraySpans.find((s) => s.kind === 'reversal' && s.meta.type === 'withdraw');
    assert.ok(revSpan, `应生成 withdraw reversal span: ${text}`);
    assert.equal(
      revSpan.meta.key,
      before.parsed.reversals[0].key,
      `xraySpans key (${revSpan.meta.key}) 必须与 parsed.reversals[0].key (${before.parsed.reversals[0].key}) 100% 一致`
    );

    // 传入 span.meta.key 复活，验证彻底移出 outOfScope 并回归 goals
    const after = compile(text, { restoredReversals: [revSpan.meta.key] });
    assertXrayInvariants(after, 'code_comma_after');
    assert.equal(after.parsed.reversals[0].restored, true);
    assert.equal(after.parsed.constraints.outOfScope.length, 0);
    assert.ok(after.parsed.goals.some((g) => g.includes('`')), '复活后主目标应保留反引号代码段');
    const afterSpan = after.xraySpans.find((s) => s.kind === 'reversal' && s.meta.type === 'withdraw');
    assert.equal(afterSpan.meta.restored, true);
  }
});

test('61. Audit Fix 5 回归：8000 字符截断边界遇 UTF-16 Surrogate Pair（Emoji）不劈裂', () => {
  const emojiInput = 'a'.repeat(7999) + '🚀' + '跳跃发飘';
  const res = compile(emojiInput);
  assert.equal(res.input.truncated, true);
  assertXrayInvariants(res, 'emoji_surrogate_cut');

  const lastSpan = res.xraySpans[res.xraySpans.length - 1];
  assert.deepStrictEqual(lastSpan.meta, { truncated: true });
  assert.equal(lastSpan.start, 7999, '高代理位于索引 7999 时应回退 1 位至 7999 截断，避免劈裂 Emoji');
  assert.ok(lastSpan.text.startsWith('🚀'), '完整 Emoji 应保留在截断尾段首位');

  // 验证截断前段末尾与尾段首位均无孤立代理码元
  const prevSpan = res.xraySpans[res.xraySpans.length - 2];
  const prevLastCode = prevSpan.text.charCodeAt(prevSpan.text.length - 1);
  assert.equal(prevLastCode >= 0xd800 && prevLastCode <= 0xdbff, false, '截断前段末尾不得残留孤立高代理码元');
});
