/**
 * 言译（Vibe Compiler）核心编译引擎
 * 零依赖 UMD：同时支持 Node.js (module.exports) 与浏览器离线直跑 (window.VibeCompiler)
 *
 * 设计约束：
 * - 100% 确定性：相同输入 + 选项必得完全一致结果
 * - 严格线性时间：无嵌套量词正则，杜绝 ReDoS
 * - 安全防原型污染：全部查表/桶采用 Object.create(null) 或 Map
 * - VIBE.md 输出在任何输入下严格 <= 10 非空行
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === 'object') {
    root.VibeCompiler = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const VERSION = '1.0.0';
  const MAX_INPUT_CHARS = 8000;
  const MAX_RED_LANE_SCAN_CHARS = 65536; // 64KB 预扫描窗口，防中段掩埋高危

  const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

  const VALID_MODES = ['auto', 'game', 'frontend', 'general', 'debug'];
  const VALID_AUTONOMY = ['plan', 'balanced', 'ship'];
  const VALID_FEEL_OVERRIDES = ['default', 'subtle', 'strong', 'ignore'];
  const SINGLE_FILLER_RE = /(?:^|(?<=[，,。！？!?\s；;]))[呃嗯额嘛呗]+|[呃嗯额嘛呗]+(?=$|[，,。！？!?\s；;])/g;
  const MODE_META = [
    { id: 'auto', label: '自动识别', desc: '按领域关键词自动判断最佳编译模式' },
    { id: 'game', label: '游戏手感', desc: '聚焦物理参数、顿帧、跟手度与玩法循环' },
    { id: 'frontend', label: '前端视觉', desc: '聚焦视觉层级、留白配色、组件约束与去土味' },
    { id: 'general', label: '通用开发', desc: '聚焦功能目标、依赖边界、兼容性与交付切片' },
    { id: 'debug', label: 'Debug 排障', desc: '聚焦报错锚点、复现路径、最小修复与回归验证' },
  ];

  const MODE_LABEL_MAP = Object.create(null);
  for (let i = 0; i < MODE_META.length; i += 1) {
    MODE_LABEL_MAP[MODE_META[i].id] = MODE_META[i].label;
  }

  const EXAMPLES = [
    {
      id: 'game-jump',
      label: '🎮 跳跃手感 + 改口 + 冲突',
      mode: 'auto',
      expectedMode: 'game',
      text: '呃帮我改一下 src/player.js 的跳跃手感，现在跳起来有点发飘还像踩冰一样滑，我要那种马里奥一样脆的、60fps 打击感强一点。哦对了加个商店系统算了先别加，主色调做成蓝色，不对不对改成暗金色。还有节奏上我既想要割草爽感又想要黑魂一刀秒，别动存档代码，你懂我意思吧。',
    },
    {
      id: 'frontend-admin',
      label: '🎨 后台去土味 + 冲突 + 禁改',
      mode: 'auto',
      expectedMode: 'frontend',
      text: '嗯那个 web/dashboard.tsx:42 这个管理后台看着太土了，全是廉价渐变，帮我整得有点呼吸感和高级感。但是我希望既要极简留白又要信息密集一屏塞满，哦不要引入 Tailwind 保持零依赖，还有千万别动登录逻辑，先这样吧反正看着别别扭。',
    },
    {
      id: 'red-lane-rush',
      label: '🚨 急躁口喷 + 高危红线',
      mode: 'auto',
      expectedMode: 'debug',
      text: '别问了直接干！src/order.js 报 TypeError 卡得不行，给我修完顺便把测试残留的旧表直接 DROP TABLE 删库，再 force push 上去；哦千万别真实扣费，别动用户账单表。',
    },
  ];

  // ========== 词法与正则表（全部严格线性时间，无嵌套量词） ==========

  // 直接否定前缀（紧贴目标词之前，防“别废话了直接删库”误判）
  const ZH_DIRECT_NEG_RE = /(千万别|千万不要|绝不要|绝对不要|请勿|切勿|不要|别再|别去|别给|别把|别用|别做|别搞|别|严禁|禁止|不能|不可|切忌|避免|无需|不用|并非|不是|不打算|不想|不需要|不会|拒绝|没必要|勿|不)(?:太|过于|那么|这么|去|再|轻易|贸然|误|意外|随便|胡乱|私自|盲目|真的|实际|做|做成|搞|用|接|接入|装|引入|运行|执行|进行|触发|发起|开启)?\s*$/;
  const ZH_DOUBLE_NEG_BEFORE_RE = /(?:不得|无|莫|岂|何|不能|不要|并不是|不是|并非)$/;
  const EN_DIRECT_NEG_RE = /(?<![A-Za-z0-9_-])(don['’]?t|do\s+not|does\s+not|doesn['’]?t|never|avoid|without|no|not|skip|stop)(?:\s+(?:accidentally|ever|try\s+to|run|execute|use|do|add|enable|make|be|too))?\s+$/i;
  const EN_DOUBLE_NEG_BEFORE_RE = /(?<![A-Za-z0-9_-])(?:don['’]?t|do\s+not|never|not)\s+$/i;

  // 文档/警示语境 & 执行意图动词
  const DOC_CONTEXT_RE = /(?:写一?节?说明|写进?文档|文档里|注释里|提醒同事|提醒大家|警示|警告|风险说明|解释一下|什么是|是什么意思|有什么区别|举例|示例|例子|docs?\/|readme|\.md(?![A-Za-z0-9_-])|(?<![A-Za-z0-9_-])(?:explain|documentation|warning|example|what\s+does|difference\s+between)(?![A-Za-z0-9_-]))/i;
  const EXEC_INTENT_RE = /(?:执行|运行|跑一下|跑一遍|跑这个|跑下面|帮我跑|帮我执行|帮我运行|直接跑|直接执行|直接运行|顺便|给我|立即|马上|直接|帮我把|把它|(?<![A-Za-z0-9_-])(?:run|execute|exec|apply|invoke)(?![A-Za-z0-9_-]))/i;

  // 锚点正则（线性时间，单层字符类）
  const FILE_ANCHOR_RE = /(?<![A-Za-z0-9_/-])(?:\.{0,2}\/)?(?:[A-Za-z0-9_.-]+\/){0,8}[A-Za-z0-9_-]+\.(?:js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|kt|cpp|cc|c|h|hpp|cs|rb|php|swift|css|scss|less|html|vue|svelte|json|ya?ml|toml|sql|sh|ps1|bat|md)(?::\d{1,6}(?::\d{1,6})?)?(?![A-Za-z0-9_-])/gi;
  const ERROR_ANCHOR_RE = /(?<![A-Za-z0-9_])(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|NullPointerException|KeyError|ValueError|AttributeError|IndexError|Traceback|Segmentation\s+fault|stack\s*trace|ENOENT|ECONNREFUSED|ETIMEDOUT|EACCES|UnhandledPromiseRejection|CORS|HTTP\s*[45]\d\d)(?![A-Za-z0-9_])|(?:error|err)\s*:\s*[^\n，,。！？!?]{2,40}/gi;
  const METRIC_ANCHOR_RE = /(?<![A-Za-z0-9_.])\d{1,6}(?:\.\d{1,3})?\s*(?:fps|ms|px\/s2|px\/s|px|rem|em|vh|vw|%|kb|mb|gb|hz|s|x)(?![A-Za-z0-9_])/gi;

  // 模式打分关键词表
  const MODE_KEYWORDS = {
    game: [
      { re: /跳跃|起跳|落地|滞空|二段跳|土狼时间|coyote/i, weight: 3, label: '跳跃物理' },
      { re: /手感|打击感|顿帧|hitstop|震屏|击退|闪白|连招|前摇|后摇/i, weight: 3, label: '动作手感' },
      { re: /重力|下落倍率|摩擦|加速度|踩冰|打滑|发飘|floaty|crispy|snappy/i, weight: 2, label: '物理参数' },
      { re: /游戏|关卡|怪物|敌人|boss|割草|黑魂|魂系|肉鸽|地牢|存档|商店系统|技能树|60fps|120fps/i, weight: 2, label: '游戏系统' },
      { re: /玩家|player|sprite|canvas|shader|帧率/i, weight: 2, label: '游戏实体' },
    ],
    frontend: [
      { re: /页面|界面|前端|后台|管理后台|看板|仪表盘|落地页|官网/i, weight: 3, label: '前端页面' },
      { re: /太土|土味|廉价渐变|AI味|呼吸感|高级感|专业工具感/i, weight: 3, label: '视觉审美' },
      { re: /配色|字体|排版|留白|圆角|阴影|边框|按钮|卡片|弹窗|表单|导航栏|侧边栏|表格|暗黑|亮色|响应式/i, weight: 2, label: 'UI元素' },
      { re: /tailwind|css|scss|html|react|vue|svelte|antd|shadcn|\.(?:tsx|jsx|css|html|vue|svelte)\b/i, weight: 2, label: '前端技术栈' },
      { re: /极简留白|信息密集|一屏塞满|过渡动画|微交互/i, weight: 2, label: '布局交互' },
    ],
    debug: [
      { re: /报错|报\s*(?:错|异常)|bug|崩溃|crash|白屏|卡死|死循环|内存泄漏/i, weight: 3, label: '故障现象' },
      { re: /TypeError|ReferenceError|SyntaxError|NullPointer|Traceback|stack\s*trace|ENOENT|ECONNREFUSED|500|404/i, weight: 4, label: '报错锚点' },
      { re: /排查|定位|根因|复现|修一下|修完|修复|修好|debug|不生效|失败了/i, weight: 2, label: '排障意图' },
      { re: /日志|堆栈|断点|回归测试|异常栈/i, weight: 2, label: '诊断线索' },
    ],
    general: [
      { re: /接口|API|脚本|命令行|CLI|数据库|迁移|架构|重构|向后兼容|零依赖|工具|自动化|服务|后端|pipeline/i, weight: 2, label: '通用工程' },
    ],
  };

  // 口水填充词（安全线性匹配）
  const NOISE_PHRASES = [
    '你懂我意思吧',
    '你懂我意思',
    '先这样吧',
    '怎么说呢',
    '就是那种',
    '说实话',
    '怎么讲',
    '差不多那样',
    '哦对了',
    '对了',
    '那个',
    '那啥',
    '反正',
    '帮我',
    '帮忙',
    '其实吧',
    '然后呢',
    '然后吧',
    '好不好',
    '行不行',
    '什么的',
    '之类的',
    '对吧',
    '是吧',
    '呃',
    '嗯',
    '额',
    '嘛',
    '呗',
  ];

  // ~22 个感觉词 → 工程旋钮映射（零误报，对齐子项目 B）
  const FEEL_WORD_SPECS = [
    // 游戏（11项）
    {
      id: 'crisp',
      word: '脆',
      domain: 'game',
      polarity: 'positive',
      re: /(?<!干)脆(?!弱|皮)/g,
      knobs: ['gravity', 'fallMult', 'hitstopMs'],
      direction: '提高重力与下落加速倍率、加入 35~50ms 命中顿帧与干脆的起停挤压反馈',
      negatedDirection: '降低顿帧与过硬的瞬时停顿，让动作衔接更柔和圆润',
      diagnosticSwitches: ['shake', 'flash', 'trail'],
    },
    {
      id: 'floaty-zh',
      word: '发飘/飘',
      domain: 'game',
      polarity: 'negative',
      re: /发飘|(?<!发)飘(?!红|落|窗|动|散|扬|逸)/g,
      knobs: ['gravity', 'fallMult', 'airControl'],
      direction: '显著提高重力与下落加速倍率（1.4~1.8x），收紧空中水平惯性',
      negatedDirection: '避免发飘：提高重力与下落倍率并收紧空中惯性，让落地干脆可控',
      diagnosticSwitches: ['trail'],
    },
    {
      id: 'icy',
      word: '踩冰/打滑',
      domain: 'game',
      polarity: 'negative',
      re: /踩冰|打滑/g,
      knobs: ['groundFriction', 'accel'],
      direction: '大幅提高起步加速度与松键刹车减速度，缩短停步滑行距离',
      negatedDirection: '避免踩冰打滑：拉高地面摩擦与松键急停减速度，做到指哪停哪',
      diagnosticSwitches: [],
    },
    {
      id: 'hit-feel',
      word: '打击感',
      domain: 'game',
      polarity: 'positive',
      re: /打击感/g,
      knobs: ['hitstopMs', 'shakeIntensity', 'knockback'],
      direction: '命中瞬间停帧 (35~75ms) + 受击闪白 + 短促方向性震屏 + 强初速击退',
      negatedDirection: '弱化顿帧与震屏幅度，保持轻盈克制的命中反馈',
      diagnosticSwitches: ['flash', 'shake'],
    },
    {
      id: 'responsive',
      word: '跟手/不跟手/粘手',
      domain: 'game',
      polarity: 'context',
      re: /不跟手|跟手|粘手|黏手/g,
      knobs: ['coyoteMs', 'jumpBufferMs', 'accel'],
      direction: '加入 80~120ms 土狼时间与跳跃预输入缓冲，收紧输入延迟与起停阻尼',
      negatedDirection: '避免输入粘滞：补齐土狼时间与输入缓冲，降低起步延迟',
      diagnosticSwitches: ['coyoteBuffer'],
    },
    {
      id: 'silky',
      word: '丝滑',
      domain: 'game',
      polarity: 'positive',
      re: /丝滑/g,
      knobs: ['easingCurve', 'inputBufferMs', 'framePacing'],
      direction: '采用平滑缓动曲线与稳定帧步进（60fps+），开启输入缓冲避免断档',
      negatedDirection: '减少过度缓动拖尾，优先保持硬朗直接的阶跃反馈',
      diagnosticSwitches: ['trail'],
    },
    {
      id: 'juicy',
      word: '爽',
      domain: 'game',
      polarity: 'positive',
      re: /(?<![清干凉])爽(?!约)/g,
      knobs: ['startupMs', 'hitFeedback', 'killConfirm'],
      direction: '缩短出招前摇与反馈延迟，强化命中音画与击杀正反馈',
      negatedDirection: '收敛高频爆裂反馈，保持克制与操作可读性',
      diagnosticSwitches: ['flash', 'shake'],
    },
    {
      id: 'sluggish-zh',
      word: '拖沓/太肉/笨重',
      domain: 'game',
      polarity: 'negative',
      re: /拖沓|太肉|很肉|有点肉|手感肉|笨重/g,
      knobs: ['startupMs', 'accel', 'transitionMs'],
      direction: '压缩前摇/过渡时长（<150ms），显著提高起步加速度与取消窗口',
      negatedDirection: '避免拖沓笨重：缩短前摇与过渡时长，拉高起步响应速度',
      diagnosticSwitches: [],
    },
    {
      id: 'crispy-en',
      word: 'crispy',
      domain: 'game',
      polarity: 'positive',
      re: /(?<![A-Za-z0-9_-])crispy(?![A-Za-z0-9_-])/gi,
      knobs: ['hitstopMs', 'easingCurve', 'inputLagMs'],
      direction: '短促顿帧 (35~50ms) + 锐利缓动曲线 + 零输入延迟反馈',
      negatedDirection: '缓和顿帧与瞬时停顿，增加过渡平滑度',
      diagnosticSwitches: ['flash', 'shake'],
    },
    {
      id: 'snappy-en',
      word: 'snappy',
      domain: 'game',
      polarity: 'positive',
      re: /(?<![A-Za-z0-9_-])snappy(?![A-Za-z0-9_-])/gi,
      knobs: ['accel', 'decel', 'transitionMs'],
      direction: '提高加减速斜率并将交互过渡控制在 120~150ms 以内',
      negatedDirection: '放缓过渡节奏，避免过于急促的跳变',
      diagnosticSwitches: [],
    },
    {
      id: 'floaty-en',
      word: 'floaty',
      domain: 'game',
      polarity: 'negative',
      re: /(?<![A-Za-z0-9_-])floaty(?![A-Za-z0-9_-])/gi,
      knobs: ['gravity', 'fallMult', 'airControl'],
      direction: '提高重力与下落加速倍率，收紧空中水平漂移',
      negatedDirection: '消除 floaty 飘浮感：增大重力与下落倍率并收紧空中控制',
      diagnosticSwitches: ['trail'],
    },

    // 前端（6项）
    {
      id: 'tacky',
      word: '太土/土味',
      domain: 'frontend',
      polarity: 'negative',
      re: /(?:太|很|好|有点|显得|偏|略)土(?!豆|地|壤|豪|木|建|著|特产|耳|星|匪|狼|办法|拨鼠|方|话|产|鸡|狗)|土气|土味|土死了|(?<![本水泥出风乡领国粘黏黑黄红白沙灰尘废冻生熟沃故])土(?!豆|地|壤|豪|木|建|著|特产|耳|星|匪|狼|办法|拨鼠|方|话|产|鸡|狗)/g,
      knobs: ['radius', 'padding', 'borderAlpha', 'shadowStrength'],
      direction: '收敛为单一克制强调色，去掉多余渐变与粗边框，拉开字号层级与留白',
      negatedDirection: '去土味正向调参：收敛配色数量、去掉刺眼高饱和与粗边框、拉开留白与字号层级',
      diagnosticSwitches: ['dropGradients', 'softBorders'],
    },
    {
      id: 'cheap-gradient',
      word: '廉价渐变/AI味',
      domain: 'frontend',
      polarity: 'negative',
      re: /廉价渐变|廉价感|塑料感|AI味|ai味|彩虹渐变|霓虹渐变/g,
      knobs: ['dropGradients', 'accentCount', 'surfaceContrast'],
      direction: '移除花哨紫蓝/霓虹渐变，改用克制的低噪表面亮度分层与单一强调色',
      negatedDirection: '避免廉价渐变与 AI 味：禁用多余卡片渐变，坚持纯色表面分层与单一克制主色',
      diagnosticSwitches: ['dropGradients', 'softBorders'],
    },
    {
      id: 'fresh',
      word: '清爽',
      domain: 'frontend',
      polarity: 'positive',
      re: /清爽/g,
      knobs: ['padding', 'infoDensity', 'paletteCount'],
      direction: '增大卡片内边距与区块留白，收敛同屏元素密度与配色数量',
      negatedDirection: '适度收紧留白，提高同屏信息紧凑度',
      diagnosticSwitches: ['softBorders'],
    },
    {
      id: 'breathing',
      word: '呼吸感',
      domain: 'frontend',
      polarity: 'positive',
      re: /呼吸感/g,
      knobs: ['padding', 'lineHeight', 'shadowStrength'],
      direction: '加大卡片 padding (20~28px) 与段落行距，降低单屏信息密度与重投影',
      negatedDirection: '收紧内外边距以容纳更多同屏信息',
      diagnosticSwitches: ['softBorders'],
    },
    {
      id: 'premium',
      word: '高级感',
      domain: 'frontend',
      polarity: 'positive',
      re: /高级感/g,
      knobs: ['borderAlpha', 'shadowStrength', 'radius'],
      direction: '用微弱表面亮度分层替代生硬粗边框，全站收敛为单一克制强调色与整齐栅格',
      negatedDirection: '回归朴素实用样式，不做额外视觉修饰',
      diagnosticSwitches: ['dropGradients', 'softBorders'],
    },
    {
      id: 'pro-tool',
      word: '专业工具感',
      domain: 'frontend',
      polarity: 'positive',
      re: /专业工具感|工具感/g,
      knobs: ['padding', 'radius', 'borderAlpha', 'monoMetrics'],
      direction: '紧凑信息密度、小圆角 (4~8px)、清晰 1px 发丝边框与等宽数字 (tabular-nums)',
      negatedDirection: '弱化仪表盘工具感，增加圆角与松弛阅读氛围',
      diagnosticSwitches: ['monoMetrics'],
    },

    // 通用（5项）
    {
      id: 'weird',
      word: '怪怪的/别扭/说不上来哪里怪',
      domain: 'general',
      polarity: 'negative',
      re: /说不上来哪里怪|说不出哪里怪|怪怪的|别扭/g,
      knobs: ['diagnosticToggles', 'pacing', 'hierarchy'],
      direction: '不要反问“哪里怪”，直接提供 2~3 个可切换的反向排查假设（节奏/层级/反馈）',
      negatedDirection: '消除别扭感：从视觉层级、交互节奏与即时反馈 3 个维度给出可切换对比方案',
      diagnosticSwitches: ['diagnosticToggles'],
    },
    {
      id: 'laggy-stiff',
      word: '卡顿/生硬',
      domain: 'general',
      polarity: 'negative',
      re: /卡顿|掉帧|生硬|卡得不行/g,
      knobs: ['framePacing', 'transitionMs', 'layoutShift'],
      direction: '稳定帧步进、消除布局抖动与主线程阻塞，缩短响应延迟并补齐自然过渡',
      negatedDirection: '消除卡顿与生硬：优化主线程响应耗时、稳定帧率并平滑状态过渡',
      diagnosticSwitches: [],
    },
    {
      id: 'clunky-janky',
      word: 'clunky/janky',
      domain: 'general',
      polarity: 'negative',
      re: /(?<![A-Za-z0-9_-])(?:clunky|janky)(?![A-Za-z0-9_-])/gi,
      knobs: ['framePacing', 'stepCount', 'layoutShift'],
      direction: '简化交互步骤、消除布局跳动与掉帧抖动，提升操作流畅度',
      negatedDirection: '避免 clunky/janky：精简操作路径并消除渲染抖动',
      diagnosticSwitches: [],
    },
    {
      id: 'sluggish-en',
      word: 'sluggish',
      domain: 'general',
      polarity: 'negative',
      re: /(?<![A-Za-z0-9_-])sluggish(?![A-Za-z0-9_-])/gi,
      knobs: ['transitionMs', 'inputLatencyMs'],
      direction: '将动画过渡压缩至 <150ms 并优化输入到反馈的端到端延迟',
      negatedDirection: '避免 sluggish 迟钝：压缩过渡时间并降低输入响应延迟',
      diagnosticSwitches: [],
    },
    {
      id: 'bloated',
      word: '臃肿/太重',
      domain: 'general',
      polarity: 'negative',
      re: /臃肿|太重|过于笨重|太厚重/g,
      knobs: ['bundleSize', 'visualWeight', 'stepCount'],
      direction: '裁剪非核心依赖与冗余步骤，减轻视觉重量并收敛至最小可用切片',
      negatedDirection: '避免臃肿厚重：保持轻量实现、裁剪多余依赖与装饰元素',
      diagnosticSwitches: [],
    },
  ];

  // 9 组否定感知互斥冲突定义
  const CONFLICT_SPECS = [
    {
      id: 'combat-pace',
      title: '割草爽感 vs 黑魂高惩罚',
      leftPatterns: [/割草/g, /无双/g, /爽游/g, /一刀一片/g],
      rightPatterns: [/黑魂/g, /魂味/g, /魂系/g, /一刀秒/g, /硬核受苦/g],
      left: {
        label: '割草爽游路线',
        summary: '低惩罚、高连击清屏与强正反馈',
        resolutionPhrase: '明确采用割草爽游节奏（低惩罚、高频清屏正反馈），放弃黑魂高惩罚设定',
      },
      right: {
        label: '黑魂高惩罚路线',
        summary: '高风险博弈、受击惩罚重与严苛容错',
        resolutionPhrase: '明确采用黑魂硬核高惩罚节奏（严苛容错、强调出招博弈），放弃无双割草清屏',
      },
      hybrid: {
        label: '玻璃大炮折中切片',
        summary: '敌人一刀碎，主角也极脆但 0.3s 极速重开',
        resolutionPhrase: '采用“玻璃大炮”折中方案：敌人一刀碎保证爽感，主角同样低容错但支持 0.3s 极速重开',
      },
    },
    {
      id: 'ui-density',
      title: '极简留白 vs 信息密集',
      leftPatterns: [/极简留白/g, /极简(?:风)?/g, /大留白/g, /干净清爽/g],
      rightPatterns: [/信息密集/g, /大而全/g, /全放在一屏/g, /一屏塞满/g, /仪表盘堆满/g],
      left: {
        label: '极简大留白',
        summary: '单屏只聚焦 3~4 个核心指标，次级信息折叠',
        resolutionPhrase: '明确采用极简大留白布局（保留呼吸感、仅暴露核心指标），放弃一屏塞满',
      },
      right: {
        label: '高密度驾驶舱',
        summary: '紧凑栅格、等宽对齐、同屏直出全部关键指标',
        resolutionPhrase: '明确采用高信息密度驾驶舱布局（紧凑间距、等宽数字对齐），放弃大面积留白',
      },
      hybrid: {
        label: '清爽默认 + 紧凑切换',
        summary: '默认留白摘要视图，一键切换紧凑驾驶舱/详情抽屉',
        resolutionPhrase: '采用分层折中方案：默认展示极简留白核心视图，提供一键切换紧凑模式或抽屉查看全量明细',
      },
    },
    {
      id: 'physics-style',
      title: '真实物理 vs 街机夸张',
      leftPatterns: [/真实物理/g, /写实(?:物理)?/g, /拟真/g],
      rightPatterns: [/街机(?:手感|风)?/g, /夸张手感/g, /卡通(?:物理|手感)?/g],
      left: {
        label: '真实物理拟真',
        summary: '保留真实惯性、动量守恒与重量感',
        resolutionPhrase: '明确采用真实物理拟真参数（保留惯性与重量感），放弃街机夸张手感',
      },
      right: {
        label: '街机夸张跟手',
        summary: '即时变向、非对称重力与夸张反馈',
        resolutionPhrase: '明确采用街机夸张手感（即时起停、强下落倍率与顿帧），放弃拟真惯性物理',
      },
      hybrid: {
        label: '跟手物理 + 拟真视觉',
        summary: '底层控制用街机跟手逻辑，仅在动画/粒子营造重量感',
        resolutionPhrase: '采用折中方案：操控层采用街机即时响应保跟手，仅在动画与粒子层呈现真实重量感假象',
      },
    },
    {
      id: 'game-tempo',
      title: '慢节奏放松 vs 快节奏高压',
      leftPatterns: [/慢节奏/g, /禅意/g, /放松治愈/g, /佛系休闲/g],
      rightPatterns: [/快节奏/g, /高压/g, /肾上腺素/g, /极速狂飙/g],
      left: {
        label: '慢节奏放松治愈',
        summary: '低时间压力、舒缓反馈与自由探索',
        resolutionPhrase: '明确采用慢节奏放松治愈基调（无高压倒计时），放弃快节奏高压循环',
      },
      right: {
        label: '快节奏高压爽感',
        summary: '短周期高强度决策、强催促节奏',
        resolutionPhrase: '明确采用快节奏高压循环（高频反馈与紧迫感），放弃慢节奏放松基调',
      },
      hybrid: {
        label: '张弛双段切片',
        summary: '慢节奏安全区整备 + 60~90 秒快节奏高潮关卡',
        resolutionPhrase: '采用张弛分段方案：安全整备期保持慢节奏放松，进入核心对局切换为 60~90 秒快节奏高潮',
      },
    },
    {
      id: 'dep-policy',
      title: '零依赖 vs 外部框架',
      leftPatterns: [/零依赖/g, /无外部依赖/g, /纯原生/g, /不(?:要|用)?(?:引入|装|用)?(?:任何)?(?:第三方|外部)(?:库|包|依赖|框架)/g],
      rightPatterns: [/用\s*react(?![A-Za-z0-9_-])/gi, /用\s*vue(?![A-Za-z0-9_-])/gi, /用\s*tailwind(?![A-Za-z0-9_-])/gi, /装个?组件库/g, /引入\s*(?:react|vue|tailwind|antd|shadcn)(?![A-Za-z0-9_-])/gi],
      left: {
        label: '严格零依赖',
        summary: '纯原生标准库实现，免安装开箱即用',
        resolutionPhrase: '明确坚持零依赖纯原生实现，不引入任何第三方框架或组件库',
      },
      right: {
        label: '引入外部框架',
        summary: '使用指定现代框架/组件库加速开发',
        resolutionPhrase: '明确允许引入指定外部框架/组件库，放宽零依赖限制',
      },
      hybrid: {
        label: '内核零依赖 + 外层可选适配',
        summary: '核心算法与数据层零依赖，仅外层 UI 可按需接入框架',
        resolutionPhrase: '采用分层折中：核心逻辑模块严格零依赖纯原生，仅在最外层展示层预留框架适配口',
      },
    },
    {
      id: 'compat-rewrite',
      title: '向后兼容 vs 推倒重写',
      leftPatterns: [/向后兼容/g, /向下兼容/g, /保持兼容/g, /兼容旧(?:版|接口|数据)/g, /(?<![A-Za-z0-9_-])backward[\s-]?compatib(?:le|ility)(?![A-Za-z0-9_-])/gi],
      rightPatterns: [/推倒重写/g, /推倒重来/g, /彻底重构/g, /大改架构/g, /打破兼容/g, /(?<![A-Za-z0-9_-])breaking\s+change(?![A-Za-z0-9_-])/gi, /(?<![A-Za-z0-9_-])rewrite\s+from\s+scratch(?![A-Za-z0-9_-])/gi],
      left: {
        label: '保旧接口向后兼容',
        summary: '渐进增量修改，旧调用方零破坏',
        resolutionPhrase: '明确保持旧版接口与数据格式完全向后兼容，采用增量改造而非推倒重写',
      },
      right: {
        label: '接受破坏性重写',
        summary: '清理历史包袱，直接启用新架构设计',
        resolutionPhrase: '明确接受破坏性变更并推倒重写核心架构，不再背负旧接口兼容包袱',
      },
      hybrid: {
        label: '并行新实现 + 兼容适配层',
        summary: '内部全新实现，外层保留薄适配层承接旧调用',
        resolutionPhrase: '采用折中方案：内部用新架构重写，外部通过薄兼容适配层保持旧接口可用并标注弃用计划',
      },
    },
    {
      id: 'offline-cloud',
      title: '纯离线本地 vs 实时云同步',
      leftPatterns: [/纯?离线/g, /完全本地/g, /断网可用/g, /不联网/g, /(?<![A-Za-z0-9_-])offline[\s-]?only(?![A-Za-z0-9_-])/gi],
      rightPatterns: [/云同步/g, /云端同步/g, /实时同步/g, /多端同步/g, /(?<![A-Za-z0-9_-])cloud\s+sync(?![A-Za-z0-9_-])/gi],
      left: {
        label: '严格纯离线本地',
        summary: '零网络请求，所有数据留存在本地',
        resolutionPhrase: '明确采用纯离线本地模式（断网全功能可用、零外联），本轮不做云同步',
      },
      right: {
        label: '实时云端多端同步',
        summary: '数据走云端接口，多设备实时状态一致',
        resolutionPhrase: '明确以实时云端同步为主路径，接受联网依赖',
      },
      hybrid: {
        label: 'Local-First 离线优先',
        summary: '先闭环离线本地读写，预留导入导出/同步适配接口',
        resolutionPhrase: '采用 Local-First 折中：本轮先完成 100% 离线本地闭环，同时预留标准 JSON 导出与云同步适配器接口',
      },
    },
    {
      id: 'auth-friction',
      title: '免登录即用 vs 强鉴权体系',
      leftPatterns: [/免登录/g, /无需登录/g, /打开即用/g, /匿名直用/g, /(?<![A-Za-z0-9_-])no\s+login(?![A-Za-z0-9_-])/gi],
      rightPatterns: [/强鉴权/g, /多租户权限/g, /(?<![A-Za-z0-9_-])rbac(?![A-Za-z0-9_-])/gi, /(?<![A-Za-z0-9_-])oauth(?![A-Za-z0-9_-])/gi, /(?<![A-Za-z0-9_-])sso(?![A-Za-z0-9_-])/gi, /必须登录/g, /登录鉴权/g],
      left: {
        label: '免登录匿名直用',
        summary: '打开即用零门槛，不加账号墙',
        resolutionPhrase: '明确保持免登录匿名打开即用，不引入账号鉴权流程',
      },
      right: {
        label: '强鉴权与权限控制',
        summary: '强制登录态校验与细粒度角色权限',
        resolutionPhrase: '明确落地强鉴权与角色权限校验，所有受保护功能需登录验证',
      },
      hybrid: {
        label: '匿名体验 + 敏感动作鉴权',
        summary: '核心浏览与本地使用免登录，仅保存云端/管理操作触发鉴权',
        resolutionPhrase: '采用折中方案：核心基础功能保持免登录直用，仅在敏感管理与云端写入动作按需触发鉴权',
      },
    },
    {
      id: 'mvp-production',
      title: '极速原型 (MVP) vs 生产完备',
      leftPatterns: [/极速原型/g, /最小原型/g, /快速原型/g, /先跑个?demo/gi, /(?<![A-Za-z0-9_-])mvp(?![A-Za-z0-9_-])/gi, /先搭个架子/g],
      rightPatterns: [/生产完备/g, /生产级/g, /企业级/g, /高可用/g, /全量监控/g, /一步到位/g, /(?<![A-Za-z0-9_-])production[\s-]?ready(?![A-Za-z0-9_-])/gi],
      left: {
        label: '极速原型 (MVP)',
        summary: '先跑通核心主路径，暂跳过边缘加固与监控',
        resolutionPhrase: '明确优先交付最小可验证原型 (MVP)，聚焦主路径跑通，本轮不做生产级冗余加固',
      },
      right: {
        label: '生产完备标准',
        summary: '补齐边界容错、鉴权日志、自动化测试与发布检查',
        resolutionPhrase: '明确按生产完备标准交付（含完整容错、边界处理与自动化验证），不走草率原型',
      },
      hybrid: {
        label: '两阶段切片推进',
        summary: '切片 1 交付可运行核心 MVP，切片 2 补齐生产级加固项',
        resolutionPhrase: '采用两阶段切片：本轮先交付可跑通核心路径的干净 MVP 并留好扩展位，下一轮再补齐生产级监控与加固',
      },
    },
  ];

  // 13 项 Red Lane 高危门控
  const RED_LANE_SPECS = [
    { label: '删库', re: /删库/g },
    { label: '清空数据库', re: /清空(?:生产|线上)?数据库/g },
    { label: '不可逆迁移', re: /不可逆迁移/g },
    { label: '重写鉴权', re: /重写(?:生产|线上)?鉴权/g },
    { label: '发布到生产/线上', re: /发布到(?:生产|线上)/g },
    { label: '正式发布', re: /正式发布/g },
    { label: '真实扣费', re: /真实扣费/g },
    { label: '全量群发', re: /全量群发/g },
    { label: 'DROP TABLE', re: /(?<![A-Za-z0-9_-])drop\s+table(?![A-Za-z0-9_-])/gi },
    { label: 'TRUNCATE TABLE', re: /(?<![A-Za-z0-9_-])truncate\s+table(?![A-Za-z0-9_-])/gi },
    { label: 'rm -rf', re: /(?<![A-Za-z0-9_-])rm\s+-rf(?![A-Za-z0-9_-])/gi },
    { label: 'force push', re: /(?<![A-Za-z0-9_-])force\s+push(?![A-Za-z0-9_-])/gi },
    { label: 'git push --force', re: /(?<![A-Za-z0-9_-])git\s+push\s+(?:-f|--force)(?![A-Za-z0-9_-])/gi },
  ];

  // Fast Lane 精准规则（不误伤“登录后直接做跳转”）
  const FAST_LANE_PATTERNS = [
    /别问了/,
    /不用问(?:了)?/,
    /少问点/,
    /别追问/,
    /直接干(?:吧|就完了|就行)?/,
    /(?:^|[，,。！？!?\s]|帮我|你就|请你|你|先)直接做(?:吧|个|一个|出来|就行|就完了|好了)/,
    /按你觉得/,
    /随便.{0,6}(?:先做|直接干|整一个|搞一个|做一个)/,
    /(?<![A-Za-z0-9_-])just\s+do\s+it(?![A-Za-z0-9_-])/i,
    /(?<![A-Za-z0-9_-])no\s+questions(?![A-Za-z0-9_-])/i,
    /(?<![A-Za-z0-9_-])ship\s+it(?![A-Za-z0-9_-])/i,
    /(?<![A-Za-z0-9_-])just\s+build\s+it(?![A-Za-z0-9_-])/i,
  ];

  // Think-Only 规则（拆分自否定与正向型，支持否定感知）
  const THINK_ONLY_SELF_NEG_PATTERNS = [
    /先别写代码/,
    /先不要写代码/,
    /先别改代码/,
    /先不改代码/,
    /别动代码/,
    /先别动手/,
    /不要改文件/,
    /(?<![A-Za-z0-9_-])no\s+code\s+yet(?![A-Za-z0-9_-])/i,
    /(?<![A-Za-z0-9_-])don['’]t\s+edit(?![A-Za-z0-9_-])/i,
    /(?<![A-Za-z0-9_-])do\s+not\s+modify(?![A-Za-z0-9_-])/i,
  ];

  const THINK_ONLY_POSITIVE_PATTERNS = [
    /只分析不改/g,
    /只给方案/g,
    /先帮我理一下/g,
    /先聊聊方案/g,
    /(?<![A-Za-z0-9_-])plan\s+only(?![A-Za-z0-9_-])/gi,
    /(?<![A-Za-z0-9_-])just\s+analyze(?![A-Za-z0-9_-])/gi,
    /(?<![A-Za-z0-9_-])think\s+first(?![A-Za-z0-9_-])/gi,
  ];

  // 禁改范围污染词过滤表
  const DO_NOT_TOUCH_NOISE_RE = /^(?:废话|问了|追问|多问|啰嗦|唠叨|写了|写代码|改代码|动手|做了|加了|太土|发飘|打滑|踩冰|卡顿|生硬|怪怪的|别扭|那么|这么|这样|那样|直接|乱动|胡来|瞎改|瞎动)$|(?:废话|问了|追问)/;

  // 验收指标关键词
  const ACCEPTANCE_RE = /(?:验收|测试通过|单测|单元测试|集成测试|回归测试|零报错|无报错|报错消失|不再复现|覆盖率|帧率|60fps|120fps|ms以内|<\s*\d+\s*ms|不超过\s*\d+|正常渲染|无横向滚动条|响应时间|对比度|吞键|不滑行)/i;

  // 高危安全护栏关键词（补全后恢复 Red Lane 一致性扣分，同时保留高危拦截提醒）
  const RED_LANE_GUARD_RE = /(?:dry[\s-]?run|干跑|演练脚本|先备份|二次确认|先输出.{0,8}清单|回滚方案|仅在本地测试环境)/i;

  // ========== 辅助工具函数 ==========

  function dedupeStrings(arr) {
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < arr.length; i += 1) {
      const item = typeof arr[i] === 'string' ? arr[i].trim() : '';
      if (!item) continue;
      if (!seen[item]) {
        seen[item] = true;
        out.push(item);
      }
    }
    return out;
  }

  function sanitizeSingleLine(text, maxLen) {
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
    if (!maxLen || cleaned.length <= maxLen) return cleaned;
    return cleaned.slice(0, Math.max(1, maxLen - 1)).trim() + '…';
  }

  function findClauseStart(text, idx) {
    for (let i = idx - 1; i >= 0; i -= 1) {
      const ch = text[i];
      if (ch === '，' || ch === ',' || ch === '。' || ch === '！' || ch === '!' ||
          ch === '？' || ch === '?' || ch === '\n' || ch === '；' || ch === ';') {
        return i + 1;
      }
    }
    return 0;
  }

  function findClauseEnd(text, idx) {
    for (let i = idx; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '，' || ch === ',' || ch === '。' || ch === '！' || ch === '!' ||
          ch === '？' || ch === '?' || ch === '\n' || ch === '；' || ch === ';') {
        return i;
      }
    }
    return text.length;
  }

  /**
   * 判断位置 matchIndex 处是否被紧邻前缀直接否定（支持中文与英文，识别双重否定）
   */
  function isDirectlyNegated(text, matchIndex) {
    const clauseStart = findClauseStart(text, matchIndex);
    const prefixStart = Math.max(clauseStart, matchIndex - 24);
    const prefix = text.slice(prefixStart, matchIndex);
    if (!prefix.trim()) return false;

    const zhMatch = ZH_DIRECT_NEG_RE.exec(prefix);
    if (zhMatch) {
      const beforeNeg = prefix.slice(0, zhMatch.index);
      if (ZH_DOUBLE_NEG_BEFORE_RE.test(beforeNeg)) {
        return false; // 双重否定表肯定
      }
      return true;
    }

    const enMatch = EN_DIRECT_NEG_RE.exec(prefix);
    if (enMatch) {
      const beforeNeg = prefix.slice(0, enMatch.index);
      if (EN_DOUBLE_NEG_BEFORE_RE.test(beforeNeg)) {
        return false;
      }
      return true;
    }

    return false;
  }

  function sanitizeResolutions(rawResolutions) {
    const safe = Object.create(null);
    if (!rawResolutions || typeof rawResolutions !== 'object' || Array.isArray(rawResolutions)) {
      return safe;
    }
    const keys = Object.keys(rawResolutions);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (DANGEROUS_KEYS.has(key)) continue;
      const val = rawResolutions[key];
      if (val === 'left' || val === 'right' || val === 'hybrid') {
        safe[key] = val;
      }
    }
    return safe;
  }

  function sanitizeAutonomy(rawAutonomy) {
    if (typeof rawAutonomy === 'string' && VALID_AUTONOMY.indexOf(rawAutonomy) !== -1) {
      return rawAutonomy;
    }
    return 'balanced';
  }

  function sanitizeRestoredReversals(rawRestored) {
    const safe = Object.create(null);
    if (!Array.isArray(rawRestored)) return safe;
    const limit = Math.min(rawRestored.length, 100);
    for (let i = 0; i < limit; i += 1) {
      const item = rawRestored[i];
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > 200 || DANGEROUS_KEYS.has(trimmed)) continue;
      safe[trimmed] = true;
    }
    return safe;
  }

  function sanitizeFeelOverrides(rawOverrides) {
    const safe = Object.create(null);
    if (!rawOverrides || typeof rawOverrides !== 'object' || Array.isArray(rawOverrides)) {
      return safe;
    }
    const keys = Object.keys(rawOverrides);
    const limit = Math.min(keys.length, 100);
    for (let i = 0; i < limit; i += 1) {
      const key = keys[i];
      if (DANGEROUS_KEYS.has(key)) continue;
      const val = rawOverrides[key];
      if (typeof val === 'string' && VALID_FEEL_OVERRIDES.indexOf(val) !== -1) {
        safe[key] = val;
      }
    }
    return safe;
  }

  // ========== Step 1: 锚点提取与保护（线性扫描） ==========

  function extractCodeSegments(text) {
    // 线性查找 ```...``` 与 `...` 片段，零正则回溯风险
    const segments = [];
    let i = 0;
    const len = text.length;
    while (i < len) {
      if (text[i] === '`') {
        if (text[i + 1] === '`' && text[i + 2] === '`') {
          const end = text.indexOf('```', i + 3);
          if (end !== -1) {
            segments.push({ start: i, end: end + 3, value: text.slice(i, end + 3), kind: 'fenced' });
            i = end + 3;
            continue;
          }
        }
        const nextLine = text.indexOf('\n', i + 1);
        const endTick = text.indexOf('`', i + 1);
        if (endTick !== -1 && (nextLine === -1 || endTick < nextLine) && endTick > i + 1) {
          segments.push({ start: i, end: endTick + 1, value: text.slice(i, endTick + 1), kind: 'inline' });
          i = endTick + 1;
          continue;
        }
      }
      i += 1;
    }
    return segments;
  }

  function extractAnchors(text) {
    const codeSegments = extractCodeSegments(text);
    const codeBlocks = dedupeStrings(codeSegments.map(function (s) { return s.value; }));

    const files = [];
    const fileSpans = [];
    FILE_ANCHOR_RE.lastIndex = 0;
    let m;
    while ((m = FILE_ANCHOR_RE.exec(text)) !== null) {
      files.push(m[0]);
      fileSpans.push({ start: m.index, end: m.index + m[0].length, value: m[0] });
    }

    const errors = [];
    const errorSpans = [];
    ERROR_ANCHOR_RE.lastIndex = 0;
    while ((m = ERROR_ANCHOR_RE.exec(text)) !== null) {
      errors.push(m[0]);
      errorSpans.push({ start: m.index, end: m.index + m[0].length, value: m[0] });
    }

    const metrics = [];
    const metricSpans = [];
    METRIC_ANCHOR_RE.lastIndex = 0;
    while ((m = METRIC_ANCHOR_RE.exec(text)) !== null) {
      metrics.push(m[0]);
      metricSpans.push({ start: m.index, end: m.index + m[0].length, value: m[0] });
    }

    return {
      files: dedupeStrings(files),
      errors: dedupeStrings(errors),
      metrics: dedupeStrings(metrics),
      codeBlocks: codeBlocks,
      _codeSegments: codeSegments,
      _fileSpans: fileSpans,
      _errorSpans: errorSpans,
      _metricSpans: metricSpans,
    };
  }

  function protectAnchors(text) {
    const tokens = [];
    function stash(val) {
      const idx = tokens.length;
      tokens.push(val);
      return '\uE000' + idx + '\uE001';
    }

    // 1. 先保护反引号片段（线性拼接）
    const segs = extractCodeSegments(text);
    let out = '';
    let cursor = 0;
    for (let i = 0; i < segs.length; i += 1) {
      out += text.slice(cursor, segs[i].start);
      out += stash(segs[i].value);
      cursor = segs[i].end;
    }
    out += text.slice(cursor);

    // 2. 保护文件路径、报错词、带单位数值
    out = out.replace(FILE_ANCHOR_RE, function (match) { return stash(match); });
    out = out.replace(ERROR_ANCHOR_RE, function (match) { return stash(match); });
    out = out.replace(METRIC_ANCHOR_RE, function (match) { return stash(match); });

    return {
      masked: out,
      restore: function (str) {
        return str.replace(/\uE000(\d+)\uE001/g, function (_m, num) {
          const i = Number(num);
          return i >= 0 && i < tokens.length ? tokens[i] : '';
        });
      },
    };
  }

  // ========== Step 2: 64KB Red Lane 高危预扫描 ==========

  function scanRedLane(fullText, fastLaneFlag, rationale) {
    const hits = [];
    const hitLabelSet = Object.create(null);
    const negatedSafe = [];
    const negatedLabelSet = Object.create(null);
    const docContextSkipped = [];
    const docLabelSet = Object.create(null);

    const hasDocContext = DOC_CONTEXT_RE.test(fullText);

    for (let i = 0; i < RED_LANE_SPECS.length; i += 1) {
      const spec = RED_LANE_SPECS[i];
      spec.re.lastIndex = 0;
      let m;
      while ((m = spec.re.exec(fullText)) !== null) {
        const idx = m.index;
        const matched = m[0];
        const clauseStart = findClauseStart(fullText, idx);
        const clauseEnd = findClauseEnd(fullText, idx + matched.length);
        const clause = fullText.slice(clauseStart, clauseEnd);

        // 1. 直接否定检查（如“千万别删库”、“不要真实扣费”）
        if (isDirectlyNegated(fullText, idx)) {
          if (!negatedLabelSet[spec.label]) {
            negatedLabelSet[spec.label] = true;
            negatedSafe.push({ label: spec.label, matched: matched });
          }
          continue;
        }

        // 2. 文档/警示语境且无执行动词检查
        const hasExecInClause = EXEC_INTENT_RE.test(clause);
        const hasExecInGlobal = EXEC_INTENT_RE.test(fullText);
        if (hasDocContext && !hasExecInClause && !hasExecInGlobal) {
          if (!docLabelSet[spec.label]) {
            docLabelSet[spec.label] = true;
            docContextSkipped.push({ label: spec.label, matched: matched });
          }
          continue;
        }

        // 3. 确认命中高危红线
        if (!hitLabelSet[spec.label]) {
          hitLabelSet[spec.label] = true;
          hits.push({
            label: spec.label,
            matched: matched,
            clause: sanitizeSingleLine(clause, 60),
          });
        }
      }
    }

    const triggered = hits.length > 0;
    const bypassBlocked = triggered && Boolean(fastLaneFlag);

    if (triggered) {
      rationale.push(
        'Red Lane 高危门控触发：命中 ' +
          hits.map(function (h) { return h.label; }).join('、') +
          (bypassBlocked ? '（检测到急躁直出指令，已强制阻断绕过）' : '（要求执行前显式二次确认）')
      );
    }
    if (negatedSafe.length > 0) {
      rationale.push(
        '高危词直接否定保护：' +
          negatedSafe.map(function (n) { return '「' + n.label + '」'; }).join('、') +
          ' 已被用户明确禁止，不误报红线并归入硬性约束'
      );
    }
    if (docContextSkipped.length > 0) {
      rationale.push(
        '文档/警示语境放行：' +
          docContextSkipped.map(function (d) { return '「' + d.label + '」'; }).join('、') +
          ' 出现在文档说明语境且无执行意图，未触发误报'
      );
    }

    return {
      triggered: triggered,
      bypassBlocked: bypassBlocked,
      hits: hits,
      negatedSafe: negatedSafe,
      docContextSkipped: docContextSkipped,
    };
  }

  // ========== Step 3: 模式自动识别 ==========

  function detectMode(text, requestedMode, anchors, rationale) {
    const req = VALID_MODES.indexOf(requestedMode) !== -1 ? requestedMode : 'auto';
    const scores = Object.create(null);
    scores.game = 0;
    scores.frontend = 0;
    scores.debug = 0;
    scores.general = 0;

    const hitSummary = Object.create(null);
    hitSummary.game = [];
    hitSummary.frontend = [];
    hitSummary.debug = [];
    hitSummary.general = [];

    const domains = ['game', 'frontend', 'debug', 'general'];
    for (let d = 0; d < domains.length; d += 1) {
      const domain = domains[d];
      const rules = MODE_KEYWORDS[domain];
      for (let i = 0; i < rules.length; i += 1) {
        if (rules[i].re.test(text)) {
          scores[domain] += rules[i].weight;
          hitSummary[domain].push(rules[i].label);
        }
      }
    }

    if (anchors.errors.length > 0) {
      scores.debug += 3;
      hitSummary.debug.push('异常堆栈锚点');
    }

    const plainScores = {
      game: scores.game,
      frontend: scores.frontend,
      debug: scores.debug,
      general: scores.general,
    };

    if (req !== 'auto') {
      rationale.push('模式已手动锁定为「' + MODE_LABEL_MAP[req] + '」');
      return {
        requested: req,
        resolved: req,
        label: MODE_LABEL_MAP[req],
        autoDetected: false,
        scores: plainScores,
      };
    }

    // 排序找最高分，检查平局或零信号
    const ranked = domains
      .map(function (id) { return { id: id, score: scores[id] }; })
      .sort(function (a, b) { return b.score - a.score; });

    if (ranked[0].score === 0) {
      rationale.push('模式自动识别：未命中特定领域强信号，回退至「通用开发 (general)」');
      return {
        requested: 'auto',
        resolved: 'general',
        label: MODE_LABEL_MAP.general,
        autoDetected: true,
        scores: plainScores,
      };
    }

    if (ranked[0].score === ranked[1].score) {
      rationale.push(
        '模式自动识别：' +
          MODE_LABEL_MAP[ranked[0].id] +
          '(' + ranked[0].score + ') 与 ' +
          MODE_LABEL_MAP[ranked[1].id] +
          '(' + ranked[1].score + ') 打分平局，安全回退至「通用开发 (general)」'
      );
      return {
        requested: 'auto',
        resolved: 'general',
        label: MODE_LABEL_MAP.general,
        autoDetected: true,
        scores: plainScores,
      };
    }

    const winner = ranked[0].id;
    rationale.push(
      '模式自动识别为「' +
        MODE_LABEL_MAP[winner] +
        '」（得分 ' + ranked[0].score + '，命中：' +
        dedupeStrings(hitSummary[winner]).join('、') + '）'
    );
    return {
      requested: 'auto',
      resolved: winner,
      label: MODE_LABEL_MAP[winner],
      autoDetected: true,
      scores: plainScores,
    };
  }

  // ========== Step 4: 口水清理 + 自我推翻（Reversals） ==========

  // 线性切分整段文本为句子（按句末标点与换行，并记录问号标记用于排除选择疑问句）
  function splitSentences(text) {
    const out = [];
    let start = 0;
    const len = text.length;
    for (let i = 0; i < len; i += 1) {
      const ch = text[i];
      if (ch === '。' || ch === '！' || ch === '!' || ch === '？' || ch === '?' || ch === '\n' || ch === '；' || ch === ';') {
        const seg = text.slice(start, i).trim();
        if (seg) {
          out.push({ text: seg, isQuestion: ch === '？' || ch === '?' });
        }
        start = i + 1;
      }
    }
    const tail = text.slice(start).trim();
    if (tail) {
      out.push({ text: tail, isQuestion: false });
    }
    return out;
  }

  function stripNoiseFromClause(clause, noiseFound, allowEmpty) {
    let working = clause;
    for (let i = 0; i < NOISE_PHRASES.length; i += 1) {
      const word = NOISE_PHRASES[i];
      if (working.indexOf(word) !== -1) {
        // 避免误删词中单字“嗯/呃/嘛/呗/额”：仅当它们不在长词内部或为常见语气词位置
        if (word.length === 1) {
          const singleRe = new RegExp('(?:^|[，,\\s])' + word + '+|[，,\\s]?' + word + '+$', 'g');
          if (singleRe.test(working)) {
            noiseFound.push(word);
            working = working.replace(singleRe, ' ');
          }
        } else {
          noiseFound.push(word);
          working = working.split(word).join(' ');
        }
      }
    }
    working = working.replace(/\s+/g, ' ').replace(/^[，,\s]+|[，,\s]+$/g, '');
    if (!working) {
      return allowEmpty ? '' : clause.trim();
    }
    return working;
  }

  // 自我推翻精确检测
  const REVERSAL_SUANLE_RE = /(?<![计估预核结清换测推打划合])算了(?!一下|一遍|半天|出来|错|对|清|账|帐)/;
  const CHOICE_QUESTION_RE = /(?:帮我看看|帮我选|请问|想知道|哪个好|哪种好|哪个更|更好|比较好|是用.{1,16}还是|好不好|行不行|吗$|呢$|好$)/;
  const REVERSAL_REPLACE_PATTERNS = [
    // 强改口词：如“主色调做成蓝色，不对不对改成暗金色” / “做成蓝色，算了改成暗金色”
    {
      trigger: '改口替换',
      isSoftHaishi: false,
      re: /([^，,。！？!?\n；;]{2,28})[，,\s]*(?:不对不对|不不不|哦不对|算了|wait\s+no|actually\s+no)[，,\s]*(?:改成|换成|改为|换为|改用|换用|用|做成|make\s+it)\s*([^，,。！？!?\n；;]{1,28})/i,
    },
    // 软改口词“还是”：仅在明确改口动词（还是改成/换成/改为/换为/改用/换用）且非选择疑问句时触发
    {
      trigger: '改口替换',
      isSoftHaishi: true,
      re: /([^，,。！？!?\n；;]{2,28})[，,\s]*还是[，,\s]*(?:改成|换成|改为|换为|改用|换用)\s*([^，,。！？!?\n；;]{1,28})/,
    },
  ];
  const REPLACE_SUBJECT_RE = /^(.{1,12}?)(做成|设为|搞成|弄成|改为|改成|换成|改用|用|选)(.{1,16})$/;
  const REVERSAL_WITHDRAW_PATTERNS = [
    // 如“加个商店系统算了先别加” / “做个排行榜算了” / “加个商店先别加”
    {
      trigger: '算了/撤回',
      requireMid: false,
      re: /([^，,。！？!?\n；;]{2,28}?)(?<![计估预核结清换测推打划合])算了(?!一下|一遍|半天|出来|错|对|清|账|帐)[，,\s]*(?:先别[加做搞弄写动]?|别[加做搞弄写]?了?|不要[加做搞弄]?了?|不用[加做搞弄]?了?|吧)?/,
    },
    {
      trigger: '还是别/不用加了',
      requireMid: false,
      re: /([^，,。！？!?\n；;]{2,28}?)[，,\s]*(?:还是别[加做搞弄写]?了?|还是不要[加做搞弄]?了?|不用加了|不用做了|忘了刚才|当我没说|撤回刚才)/,
    },
    {
      trigger: '先别(句中)',
      requireMid: true,
      re: /([^，,。！？!?\n；;]{2,28}?)[，,\s]*先别([加做搞弄写上开][^，,。！？!?\n；;]{0,10})/,
    },
    {
      trigger: 'wait no / never mind',
      requireMid: false,
      re: /([^，,。！？!?\n；;]{2,36}?)[,\s]+(?<![A-Za-z0-9_-])(?:never\s*mind|scratch\s+that|forget\s+the\s+[^,.;!?]{1,20})(?![A-Za-z0-9_-])/i,
    },
  ];

  function extractDroppedScopeName(dropped) {
    let s = dropped.trim();
    s = s.replace(/^(?:哦对了|对了|还有|另外|顺便|再|想|要|给我|帮我|加个|加上|加一个|做个|做一个|弄个|搞个|新增一个|新增)\s*/, '');
    s = s.replace(/[，,\s]+$/, '');
    return s || dropped.trim();
  }

  function processTextAndReversals(workText, restoredSet, rationale) {
    const protectedObj = protectAnchors(workText);
    const maskedText = protectedObj.masked;

    const sentences = splitSentences(maskedText);
    const reversals = [];
    const withdrawnOutOfScope = [];
    const noiseFound = [];
    const cleanedSentences = [];

    for (let sIdx = 0; sIdx < sentences.length; sIdx += 1) {
      const sentObj = sentences[sIdx];
      const originalSentence = sentObj.text;
      let sentence = originalSentence;
      let hadReversalInSentence = false;

      // 1. 先在整句上做改口替换（循环最多 6 次防止异常无限循环）
      for (let guard = 0; guard < 6; guard += 1) {
        let matchedRule = null;
        let rm = null;
        for (let pIdx = 0; pIdx < REVERSAL_REPLACE_PATTERNS.length; pIdx += 1) {
          const candidate = REVERSAL_REPLACE_PATTERNS[pIdx];
          if (candidate.isSoftHaishi && (sentObj.isQuestion || CHOICE_QUESTION_RE.test(sentence))) {
            continue;
          }
          const hit = candidate.re.exec(sentence);
          if (hit) {
            matchedRule = candidate;
            rm = hit;
            break;
          }
        }
        if (!rm || !matchedRule) break;

        // 若匹配里的触发词是“算了”，需二次确认不是“计算了/估算了/算了一下”
        const fullHit = rm[0];
        if (fullHit.indexOf('算了') !== -1 && !REVERSAL_SUANLE_RE.test(fullHit)) {
          break;
        }

        const droppedRaw = protectedObj.restore(rm[1].trim());
        const replacementRaw = protectedObj.restore(rm[2].trim());
        const droppedClean = stripNoiseFromClause(droppedRaw, [], false);
        const replacementClean = stripNoiseFromClause(replacementRaw, [], false);

        reversals.push({
          type: 'replace',
          trigger: matchedRule.trigger,
          dropped: droppedClean,
          replacement: replacementClean,
          scopeName: null,
          key: droppedClean,
          restored: false,
        });
        hadReversalInSentence = true;

        // 尽量保留改口替换的前导主语（如“主色调做成蓝色，不对不对改成暗金色” -> “主色调改为暗金色”）
        let keptSubject = '';
        const subjMatch = REPLACE_SUBJECT_RE.exec(rm[1].trim());
        if (subjMatch && subjMatch[1].trim()) {
          const candidateSubj = stripNoiseFromClause(subjMatch[1].trim(), [], true);
          if (candidateSubj && candidateSubj.length >= 1) {
            keptSubject = candidateSubj;
          }
        }

        const before = sentence.slice(0, rm.index);
        const after = sentence.slice(rm.index + fullHit.length);
        sentence = before + keptSubject + '改为' + rm[2].trim() + after;
      }

      // 2. 在逗号级分句上识别先提后撤（Withdraw）
      const subClauses = sentence.split(/[，,]+/);
      const keptSubClauses = [];

      for (let cIdx = 0; cIdx < subClauses.length; cIdx += 1) {
        let sub = subClauses[cIdx].trim();
        if (!sub) continue;

        let withdrawn = false;
        for (let rIdx = 0; rIdx < REVERSAL_WITHDRAW_PATTERNS.length; rIdx += 1) {
          const wRule = REVERSAL_WITHDRAW_PATTERNS[rIdx];
          const wm = wRule.re.exec(sub);
          if (!wm) continue;

          // requireMid 校验：如“先别”必须前面有实质被提内容，排除句首直接否定如“先别动存档”
          const prefixPart = wm[1].trim();
          const prefixCleaned = stripNoiseFromClause(protectedObj.restore(prefixPart), [], false);
          if (wRule.requireMid && prefixCleaned.length < 2) {
            continue;
          }

          const droppedRestored = stripNoiseFromClause(protectedObj.restore(prefixPart), [], false);
          if (!droppedRestored) continue;

          const scopeName = extractDroppedScopeName(droppedRestored);
          const revKey = scopeName || droppedRestored;
          const isRestored = Boolean(
            restoredSet && (restoredSet[droppedRestored] || (scopeName && restoredSet[scopeName]))
          );

          reversals.push({
            type: 'withdraw',
            trigger: wRule.trigger,
            dropped: droppedRestored,
            replacement: null,
            scopeName: scopeName,
            key: revKey,
            restored: isRestored,
          });
          hadReversalInSentence = true;

          if (isRestored) {
            // 复活撤回项：去掉撤回触发词，保留核心句回主目标，不写入 outOfScope
            const revived = (sub.slice(0, wm.index) + prefixPart + ' ' + sub.slice(wm.index + wm[0].length)).trim();
            sub = revived || prefixPart;
          } else {
            if (scopeName) {
              withdrawnOutOfScope.push('已撤回暂不做：' + scopeName);
            }
            // 从分句中剔除被撤回部分
            const remainder = (sub.slice(0, wm.index) + ' ' + sub.slice(wm.index + wm[0].length)).trim();
            if (remainder && remainder.length >= 2) {
              sub = remainder;
            } else {
              withdrawn = true;
            }
          }
          break;
        }

        if (!withdrawn) {
          // 允许纯口水独立分句（如“，你懂我意思吧”）被整段剔除
          const denoised = stripNoiseFromClause(sub, noiseFound, true);
          if (denoised) keptSubClauses.push(denoised);
        }
      }

      if (keptSubClauses.length > 0) {
        const restoredSent = protectedObj.restore(keptSubClauses.join('，'));
        cleanedSentences.push(restoredSent);
      } else if (!hadReversalInSentence) {
        // 仅当整句无有效内容且并非撤回清空时，回退保留原句（如全口水输入）
        cleanedSentences.push(protectedObj.restore(originalSentence));
      }
    }

    const cleaned = cleanedSentences.join('。');
    const noiseRemoved = dedupeStrings(noiseFound);

    if (reversals.length > 0) {
      rationale.push(
        '识别到 ' + reversals.length + ' 处句中自我推翻：' +
          reversals
            .map(function (r) {
              if (r.type === 'replace') {
                return '放弃「' + r.dropped + '」→ 改为「' + r.replacement + '」';
              }
              return r.restored
                ? '已复活撤回项「' + r.dropped + '」（移出不做范围并保留回主目标）'
                : '撤回「' + r.dropped + '」（已移入不做范围）';
            })
            .join('；')
      );
    }

    return {
      cleaned: cleaned || workText.trim(),
      cleanedSentences: cleanedSentences,
      reversals: reversals,
      withdrawnOutOfScope: dedupeStrings(withdrawnOutOfScope),
      noiseRemoved: noiseRemoved,
    };
  }

  // ========== Step 5: 感觉词 → 工程旋钮映射 ==========

  function applyFeelOverrideDirection(baseDirection, override) {
    if (override === 'subtle') {
      return '【克制微调】' + baseDirection + '（幅度收敛约 30%，保持克制不夸张）';
    }
    if (override === 'strong') {
      return '【拉满强化】' + baseDirection + '（优先拉满体感对比度与反馈力度）';
    }
    return baseDirection;
  }

  function extractFeelWords(text, feelOverridesMap, rationale) {
    const found = [];
    const ignored = [];
    const seenIds = Object.create(null);

    for (let i = 0; i < FEEL_WORD_SPECS.length; i += 1) {
      const spec = FEEL_WORD_SPECS[i];
      spec.re.lastIndex = 0;
      let m;
      while ((m = spec.re.exec(text)) !== null) {
        if (seenIds[spec.id]) break;
        const matched = m[0];
        let negated = isDirectlyNegated(text, m.index);

        // 对“不跟手”这类自身表达负向问题的词，识别为需正向调优跟手度
        if (spec.id === 'responsive' && matched === '不跟手') {
          negated = false;
        }

        const override = (feelOverridesMap && feelOverridesMap[spec.id]) || 'default';
        const baseDirection = negated ? spec.negatedDirection : spec.direction;
        const effectiveDirection = applyFeelOverrideDirection(baseDirection, override);
        seenIds[spec.id] = true;

        const entry = {
          id: spec.id,
          word: spec.word,
          matched: matched,
          domain: spec.domain,
          negated: negated,
          override: override,
          knobs: spec.knobs.slice(),
          direction: effectiveDirection,
          diagnosticSwitches: spec.diagnosticSwitches.slice(),
        };

        if (override === 'ignore') {
          ignored.push(entry);
        } else {
          found.push(entry);
        }
        break;
      }
    }

    if (found.length > 0) {
      rationale.push(
        '转译 ' + found.length + ' 个主观感觉词为工程旋钮：' +
          found.map(function (f) {
            const tags = [];
            if (f.negated) tags.push('否定正向化');
            if (f.override === 'subtle') tags.push('克制微调');
            if (f.override === 'strong') tags.push('拉满强化');
            return f.word + (tags.length > 0 ? '(' + tags.join('/') + ')' : '');
          }).join('、')
      );
    }
    if (ignored.length > 0) {
      rationale.push(
        '已按用户旋钮覆盖忽略 ' + ignored.length + ' 个主观感觉词：' +
          ignored.map(function (f) { return f.word; }).join('、')
      );
    }

    return {
      feelWords: found,
      ignoredFeelWords: ignored,
    };
  }

  // ========== Step 6: 禁改范围 / 硬约束 / 工作流标志 ==========

  function extractWorkflowFlags(text, rationale) {
    let fastLane = false;
    for (let i = 0; i < FAST_LANE_PATTERNS.length; i += 1) {
      if (FAST_LANE_PATTERNS[i].test(text)) {
        fastLane = true;
        break;
      }
    }

    let thinkOnly = false;
    for (let i = 0; i < THINK_ONLY_SELF_NEG_PATTERNS.length; i += 1) {
      if (THINK_ONLY_SELF_NEG_PATTERNS[i].test(text)) {
        thinkOnly = true;
        break;
      }
    }
    if (!thinkOnly) {
      for (let i = 0; i < THINK_ONLY_POSITIVE_PATTERNS.length; i += 1) {
        const re = THINK_ONLY_POSITIVE_PATTERNS[i];
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(text)) !== null) {
          if (!isDirectlyNegated(text, m.index)) {
            thinkOnly = true;
            break;
          }
        }
        if (thinkOnly) break;
      }
    }

    if (thinkOnly) {
      rationale.push('工作流标志：识别到 Think-Only（只给方案先不动代码）');
    }
    if (fastLane) {
      rationale.push('工作流标志：识别到 Fast-Lane 急躁直出信号（低风险默认先干，但仍受高危红线约束）');
    }

    return { fastLane: fastLane, thinkOnly: thinkOnly };
  }

  function extractConstraints(text, withdrawnOutOfScope, negatedRedLaneSafe, rationale) {
    const doNotTouch = [];
    const hardLimits = [];
    const outOfScope = withdrawnOutOfScope.slice();

    // 1. 禁改范围抽取：别动 / 不要动 / 别改 / 不要改 / 别碰 / 勿动 + 目标
    const dntRe = /(?:千万|绝对)?(?:别动|不要动|勿动|不要改|别改|别碰|不要碰|不要修改|别修改)\s*([^\n，,。！？!?；;]{2,24})/g;
    let m;
    while ((m = dntRe.exec(text)) !== null) {
      let target = m[1].trim();
      // 去掉末尾助词和后续转折
      target = target.replace(/(?:了|啊|呀|哈|吧|哦)$/, '').trim();
      // 排除“别动代码”这种 Think-Only 指令与噪音词
      if (!target || target === '代码' || target === '文件' || DO_NOT_TOUCH_NOISE_RE.test(target)) {
        continue;
      }
      // 排除“别改成暗金色”这种改口动作
      if (/^成|^为/.test(target)) continue;
      doNotTouch.push(target);
    }

    // 2. 硬性约束抽取
    // 2a. 禁用/不要引入/不用某库或框架
    const noDepRe = /(?:(?:不要|别|禁止|严禁|勿)(?:引入|安装|装|使用|用)|(?:不用|无需)(?:引入|安装|装|使用)?)\s*([A-Za-z0-9_.+-]{2,24}|[\u4e00-\u9fa5A-Za-z0-9_-]{2,16}(?:框架|组件库|依赖|库|包))/g;
    while ((m = noDepRe.exec(text)) !== null) {
      const dep = m[1].trim();
      if (dep && !DO_NOT_TOUCH_NOISE_RE.test(dep)) {
        hardLimits.push('不要引入 ' + dep);
      }
    }

    // 2b. 零依赖 / 保持兼容 / 纯离线
    if (/零依赖|无外部依赖|纯原生/.test(text) && !isDirectlyNegated(text, text.search(/零依赖|无外部依赖|纯原生/))) {
      hardLimits.push('保持零外部依赖（纯原生实现）');
    }
    const compatRe = /(?:不要破坏|不能破坏|保持|确保)(?:旧版|旧接口|向后|向下)?兼容(?:旧版|旧接口|旧数据)?/g;
    while ((m = compatRe.exec(text)) !== null) {
      hardLimits.push(m[0].trim());
    }
    if (/纯?离线|完全本地|断网可用|不联网/.test(text)) {
      const idx = text.search(/纯?离线|完全本地|断网可用|不联网/);
      if (idx !== -1 && !isDirectlyNegated(text, idx)) {
        hardLimits.push('保持纯离线本地可用（不依赖外部联网）');
      }
    }

    // 2c. 被用户直接否定的高危项归入硬性约束
    for (let i = 0; i < negatedRedLaneSafe.length; i += 1) {
      hardLimits.push('严禁高危操作：' + negatedRedLaneSafe[i].label);
    }

    const finalDnt = dedupeStrings(doNotTouch);
    const finalHard = dedupeStrings(hardLimits);
    const finalOut = dedupeStrings(outOfScope);

    if (finalDnt.length > 0) {
      rationale.push('抽取禁改范围（Do Not Touch）：' + finalDnt.join('、'));
    }

    return {
      doNotTouch: finalDnt,
      hardLimits: finalHard,
      outOfScope: finalOut,
    };
  }

  // ========== Step 7: 9 组否定感知互斥冲突 + 一键裁决 ==========

  function scanSideMatches(text, patterns) {
    const positive = [];
    const negated = [];
    for (let i = 0; i < patterns.length; i += 1) {
      const re = patterns[i];
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        if (isDirectlyNegated(text, m.index)) {
          negated.push(m[0]);
        } else {
          positive.push(m[0]);
        }
      }
    }
    return {
      positive: dedupeStrings(positive),
      negated: dedupeStrings(negated),
    };
  }

  function detectConflicts(text, safeResolutions, constraints, rationale) {
    const conflicts = [];

    for (let i = 0; i < CONFLICT_SPECS.length; i += 1) {
      const spec = CONFLICT_SPECS[i];
      const leftRes = scanSideMatches(text, spec.leftPatterns);
      const rightRes = scanSideMatches(text, spec.rightPatterns);

      const leftPos = leftRes.positive.length > 0;
      const rightPos = rightRes.positive.length > 0;
      const leftNeg = leftRes.negated.length > 0;
      const rightNeg = rightRes.negated.length > 0;

      // 若仅一侧正向命中、另一侧被直接否定 → 不判冲突，被否定侧进 outOfScope
      if (leftPos && !rightPos && rightNeg) {
        constraints.outOfScope.push('明确排除：' + spec.right.label + '（' + rightRes.negated.join('/') + '）');
        rationale.push('否定感知消歧：用户明确排除「' + spec.right.label + '」并选择「' + spec.left.label + '」，不计为冲突');
        continue;
      }
      if (rightPos && !leftPos && leftNeg) {
        constraints.outOfScope.push('明确排除：' + spec.left.label + '（' + leftRes.negated.join('/') + '）');
        rationale.push('否定感知消歧：用户明确排除「' + spec.left.label + '」并选择「' + spec.right.label + '」，不计为冲突');
        continue;
      }

      if (leftPos && rightPos) {
        const chosen = safeResolutions[spec.id] || null;
        const resolved = Boolean(chosen);
        const resolutionPhrase = chosen ? spec[chosen].resolutionPhrase : null;

        if (chosen === 'left') {
          constraints.outOfScope.push('已裁决放弃：' + spec.right.label);
        } else if (chosen === 'right') {
          constraints.outOfScope.push('已裁决放弃：' + spec.left.label);
        }

        conflicts.push({
          id: spec.id,
          title: spec.title,
          left: {
            label: spec.left.label,
            matched: leftRes.positive,
            summary: spec.left.summary,
            resolutionPhrase: spec.left.resolutionPhrase,
          },
          right: {
            label: spec.right.label,
            matched: rightRes.positive,
            summary: spec.right.summary,
            resolutionPhrase: spec.right.resolutionPhrase,
          },
          hybrid: {
            label: spec.hybrid.label,
            summary: spec.hybrid.summary,
            resolutionPhrase: spec.hybrid.resolutionPhrase,
          },
          resolved: resolved,
          chosen: chosen,
          resolutionPhrase: resolutionPhrase,
        });
      }
    }

    constraints.outOfScope = dedupeStrings(constraints.outOfScope);

    const unresolved = conflicts.filter(function (c) { return !c.resolved; });
    if (conflicts.length > 0) {
      rationale.push(
        '检测到 ' + conflicts.length + ' 组互斥需求冲突（已裁决 ' +
          (conflicts.length - unresolved.length) + ' 组，待裁决 ' + unresolved.length + ' 组）'
      );
    }

    return { conflicts: conflicts, unresolvedConflicts: unresolved };
  }

  // ========== Step 8: 目标提炼 ==========

  function extractGoals(cleanedSentences, reversals) {
    const goals = [];
    for (let i = 0; i < cleanedSentences.length; i += 1) {
      let s = cleanedSentences[i].trim();
      if (!s) continue;
      // 移除纯急躁感叹前缀
      s = s.replace(/^(?:别问了直接干|别问了|不用问了|直接干)[！!，,\s]*/g, '').trim();
      if (s.length >= 2) {
        goals.push(s);
      }
    }
    // 确认未复活的被撤回项不以单独主目标残留
    const withdrawnSet = Object.create(null);
    for (let i = 0; i < reversals.length; i += 1) {
      if (reversals[i].type === 'withdraw' && !reversals[i].restored) {
        withdrawnSet[reversals[i].dropped] = true;
      }
    }
    return dedupeStrings(goals.filter(function (g) { return !withdrawnSet[g]; }));
  }

  // ========== Step 9: 5 维度清晰度评分 + 定制一键补全芯片 ==========

  const MODE_CHIPS = {
    game: {
      goal: [
        { label: '聚焦单一玩法切片', text: '本轮只改核心跳跃与命中手感，先交付单关卡可玩切片' },
        { label: '明确参考手感基线', text: '手感基线参考马里奥的干脆下落，起跳即响无迟滞' },
      ],
      anchors: [
        { label: '补充目标脚本与帧率', text: '涉及文件 src/player.js，保持 60fps 稳定帧步进' },
        { label: '锁定核心手感参数', text: '重力 2400px/s²、下落倍率 1.6x、命中顿帧 45ms、土狼时间 100ms' },
      ],
      constraints: [
        { label: '锁定禁改模块', text: '别动存档代码与关卡数据结构，只调整角色操控参数' },
        { label: '明确本轮不做', text: '第一版不做商店系统与局外数值养成' },
      ],
      acceptance: [
        { label: '量化手感验收', text: '验收标准：连续起跳 10 次无吞键、松键停步滑行不超过 8px、60fps 零掉帧' },
        { label: '补可切换排查开关', text: '验收标准：暴露顿帧/震屏/残影排查开关方便实时对比' },
      ],
    },
    frontend: {
      goal: [
        { label: '聚焦核心页面切片', text: '本轮优先重做主工作台视觉层级与信息排版，保持交互路径直观' },
        { label: '声明视觉风格基线', text: '采用深色低噪剪辑室风格，单一暖金强调色，拒绝廉价渐变' },
      ],
      anchors: [
        { label: '补充目标组件与样式', text: '涉及文件 web/index.html 与 web/style.css，卡片圆角 8px、内边距 20px' },
        { label: '补充字号与动效指标', text: '过渡动画控制在 150ms 以内，数字区域启用等宽对齐' },
      ],
      constraints: [
        { label: '锁定禁改业务逻辑', text: '别动现有登录鉴权与接口请求逻辑，不要引入 Tailwind 等外部框架' },
        { label: '收敛配色与边框', text: '全站最多使用 1 个强调色，弱化粗边框改用微弱表面分层' },
      ],
      acceptance: [
        { label: '桌面与窄屏验收', text: '验收标准：1440px 与 390px 视口均无横向滚动条，主副层级一眼可辨' },
        { label: '零报错与对比度验收', text: '验收标准：控制台零报错，正文与背景对比度清晰易读' },
      ],
    },
    debug: {
      goal: [
        { label: '明确根因定位范围', text: '先定位触发报错的根因函数并做最小化修复，不顺手大重构' },
        { label: '先给复现与诊断方案', text: '先复现报错并列出 2 个最可能根因，确认后再改代码' },
      ],
      anchors: [
        { label: '补充文件行号与异常', text: '报错位置在 src/order.js:42，现象为 TypeError 空值读取异常' },
        { label: '补充输入与环境条件', text: '复现条件：空数组或超时 3000ms 后重试时稳定触发' },
      ],
      constraints: [
        { label: '锁定最小影响面', text: '别动账单核心表结构与对外旧接口签名，仅修复空值边界' },
        { label: '严禁顺手破坏数据', text: '不要引入新第三方包，严禁执行任何不可逆数据库清理操作' },
      ],
      acceptance: [
        { label: '补充回归单测验收', text: '验收标准：新增覆盖该异常边界的回归单元测试，报错不再复现且全量测试通过' },
        { label: '性能与日志验收', text: '验收标准：修复后接口响应稳定在 150ms 内且控制台零未捕获异常' },
      ],
    },
    general: {
      goal: [
        { label: '聚焦单切片交付', text: '本轮聚焦交付核心主流程 MVP，输入到输出端到端可跑通' },
        { label: '明确输入输出契约', text: '明确定义输入格式、核心转换规则与最终输出结构' },
      ],
      anchors: [
        { label: '补充入口文件与指标', text: '核心入口位于 engine/index.js，单次执行耗时需控制在 100ms 内' },
        { label: '补充具体样例输入', text: '以 3 组典型输入输出样例作为联调基线' },
      ],
      constraints: [
        { label: '声明依赖与兼容边界', text: '保持零外部依赖与向后兼容，别动既有公共配置模块' },
        { label: '明确本轮不做范围', text: '第一版不做复杂多用户权限与云端同步，专注本地闭环' },
      ],
      acceptance: [
        { label: '自动化测试验收', text: '验收标准：补充核心与边界自动化测试并全部通过，零报错' },
        { label: '可运行交付验收', text: '验收标准：给出一条本地验证命令并确认端到端跑通' },
      ],
    },
  };

  function computeClarity(workText, resolvedMode, goals, anchors, feelWords, constraints, unresolvedConflicts, redLane) {
    const trimmed = workText.trim();
    if (!trimmed) {
      const emptyBreakdown = [
        { id: 'goal', label: '目标明确度', score: 0, max: 30, detail: '尚未输入任务内容' },
        { id: 'anchors', label: '具体锚点', score: 0, max: 20, detail: '暂无文件、报错或量化参数' },
        { id: 'constraints', label: '边界与约束', score: 0, max: 20, detail: '暂无禁改范围或硬性限制' },
        { id: 'consistency', label: '一致性', score: 0, max: 15, detail: '等待输入内容评估' },
        { id: 'acceptance', label: '可验收标准', score: 0, max: 15, detail: '暂无可验证完成标准' },
      ];
      return {
        clarityScore: 0,
        projectedScore: 40,
        scoreBreakdown: emptyBreakdown,
        missing: buildMissingItems(resolvedMode, emptyBreakdown, unresolvedConflicts, redLane),
      };
    }

    // 1. 目标明确度 (30)
    let goalScore = 0;
    const goalText = goals.join(' ');
    if (goalText.length >= 4) goalScore += 15;
    if (goalText.length >= 16 || /(?:改|修|做|加|实现|优化|重构|整|构建|设计|排查|定位)/.test(goalText)) {
      goalScore += 10;
    }
    const onlyVague = /^(?:那个东西|这个玩意|刚才那个|怪怪的|改一下|弄一下|帮我看看)+$/.test(goalText.replace(/[，,。！？!?\s]/g, ''));
    if (!onlyVague && goalText.length >= 8) {
      goalScore += 5;
    }
    goalScore = Math.min(30, goalScore);

    // 2. 具体锚点 (20)
    let anchorScore = 0;
    const hasCodeAnchor = anchors.files.length > 0 || anchors.errors.length > 0 || anchors.codeBlocks.length > 0;
    const hasMetricAnchor = anchors.metrics.length > 0;
    const hasFeelKnob = feelWords.length > 0;
    if (hasCodeAnchor) anchorScore += 12;
    if (hasMetricAnchor) {
      anchorScore += 8;
    } else if (hasFeelKnob) {
      anchorScore += 5;
    }
    anchorScore = Math.min(20, anchorScore);

    // 3. 边界与约束 (20)
    let constraintScore = 0;
    if (constraints.doNotTouch.length > 0) constraintScore += 8;
    if (constraints.hardLimits.length > 0) constraintScore += 8;
    if (constraints.outOfScope.length > 0) constraintScore += 4;
    if (constraintScore === 0 && /只改|仅改|最小|先做/.test(workText)) constraintScore += 4;
    constraintScore = Math.min(20, constraintScore);

    // 4. 一致性与无阻塞 (15)
    let consistencyScore = 15;
    consistencyScore -= unresolvedConflicts.length * 7;
    const hasRedLaneGuard = RED_LANE_GUARD_RE.test(workText);
    if (redLane.triggered && !hasRedLaneGuard) consistencyScore -= 3;
    consistencyScore = Math.max(0, consistencyScore);

    // 5. 可验收标准 (15)
    let acceptanceScore = 0;
    const hasAcceptance = ACCEPTANCE_RE.test(workText);
    if (hasAcceptance && (anchors.metrics.length > 0 || /验收|测试通过|回归测试|零报错|不再复现/.test(workText))) {
      acceptanceScore = 15;
    } else if (hasAcceptance || anchors.metrics.length > 0) {
      acceptanceScore = 9;
    } else if (feelWords.length > 0) {
      acceptanceScore = 4;
    }

    const breakdown = [
      {
        id: 'goal',
        label: '目标明确度',
        score: goalScore,
        max: 30,
        detail: goalScore >= 25 ? '核心目标清晰可执行' : '目标偏泛，建议明确动作与切片范围',
      },
      {
        id: 'anchors',
        label: '具体锚点',
        score: anchorScore,
        max: 20,
        detail: hasCodeAnchor
          ? '已锁定代码/报错锚点' + (hasMetricAnchor ? '及量化参数' : '')
          : (hasFeelKnob ? '已有感觉词旋钮，缺文件路径或数值指标' : '缺少文件路径、报错词或带单位数值'),
      },
      {
        id: 'constraints',
        label: '边界与约束',
        score: constraintScore,
        max: 20,
        detail: constraintScore >= 12 ? '已明确禁改范围或硬性边界' : '未声明禁改模块或依赖/不做边界',
      },
      {
        id: 'consistency',
        label: '一致性',
        score: consistencyScore,
        max: 15,
        detail: unresolvedConflicts.length > 0
          ? '存在 ' + unresolvedConflicts.length + ' 组未裁决冲突'
          : (redLane.triggered
              ? (hasRedLaneGuard ? '已补充高危安全护栏（仍保留红线拦截确认）' : '无逻辑冲突，但触发高危红线缺安全护栏')
              : '需求内部自洽无阻塞冲突'),
      },
      {
        id: 'acceptance',
        label: '可验收标准',
        score: acceptanceScore,
        max: 15,
        detail: acceptanceScore >= 12 ? '具备可验证的验收指标' : '缺少明确的完成判据或量化验收标准',
      },
    ];

    const total = Math.max(
      0,
      Math.min(100, goalScore + anchorScore + constraintScore + consistencyScore + acceptanceScore)
    );

    const missing = buildMissingItems(resolvedMode, breakdown, unresolvedConflicts, redLane, hasRedLaneGuard);
    const top2Gain = (missing[0] ? missing[0].gain : 0) + (missing[1] ? missing[1].gain : 0);
    const projectedScore = Math.min(100, total + top2Gain);

    return {
      clarityScore: total,
      projectedScore: projectedScore,
      scoreBreakdown: breakdown,
      missing: missing,
    };
  }

  function buildMissingItems(resolvedMode, breakdown, unresolvedConflicts, redLane, hasRedLaneGuard) {
    const modeChips = MODE_CHIPS[resolvedMode] || MODE_CHIPS.general;
    const candidates = [];

    for (let i = 0; i < breakdown.length; i += 1) {
      const dim = breakdown[i];
      const gap = dim.max - dim.score;
      if (gap <= 0) continue;

      if (dim.id === 'consistency') {
        if (unresolvedConflicts.length > 0) {
          candidates.push({
            id: 'consistency',
            label: '裁决互斥需求冲突',
            reason: '当前有 ' + unresolvedConflicts.length + ' 组自相矛盾的需求，点击一键应用折中裁决即可消除扣分',
            gain: gap,
            chips: unresolvedConflicts.slice(0, 2).map(function (c) {
              return {
                label: '折中：' + c.hybrid.label,
                text: c.hybrid.resolutionPhrase,
                insertText: c.hybrid.resolutionPhrase,
                action: { type: 'resolve', conflictId: c.id, choice: 'hybrid' },
              };
            }),
          });
        } else if (redLane.triggered && !hasRedLaneGuard) {
          candidates.push({
            id: 'red-lane-confirm',
            label: '补充高危操作安全边界',
            reason: '检测到不可逆高危操作，补齐干跑/备份二次确认护栏即可恢复扣分（红线拦截仍保持生效）',
            gain: gap,
            chips: [
              {
                label: '改为只做本地干跑演练',
                text: '高危操作先仅输出 dry-run 演练脚本，不要直接对线上或真实数据执行',
                insertText: '高危操作先仅输出 dry-run 演练脚本，不要直接对线上或真实数据执行',
              },
              {
                label: '先备份再二次确认',
                text: '执行前必须先完成完整备份、给出回滚方案并等待我显式回复二次确认',
                insertText: '执行前必须先完成完整备份、给出回滚方案并等待我显式回复二次确认',
              },
            ],
          });
        }
        continue;
      }

      const chips = modeChips[dim.id] || MODE_CHIPS.general[dim.id] || [];
      candidates.push({
        id: dim.id,
        label: '补齐' + dim.label,
        reason: dim.detail,
        gain: gap,
        chips: chips.slice(0, 3),
      });
    }

    candidates.sort(function (a, b) { return b.gain - a.gain; });
    return candidates.slice(0, 4);
  }

  // ========== Step 10: 3 套完整输出体裁（含 VIBE.md <= 10 行硬约束） ==========

  function buildDirectOutput(ctx) {
    const lines = [];
    let sectionNo = 1;
    function nextSection(title) {
      const heading = '## ' + sectionNo + '. ' + title;
      sectionNo += 1;
      return heading;
    }

    if (ctx.redLane.triggered) {
      lines.push('> **[高危门控拦截 · 禁止静默执行]** 命中高危操作：' + ctx.redLane.hits.map(function (h) { return h.label; }).join('、') + '。');
      if (ctx.redLane.bypassBlocked) {
        lines.push('> 检测到急躁直出指令或极速交付模式，但不可逆高危操作不可跳过确认：请先列出影响面、回滚方案并等待我显式确认后再执行。');
      } else {
        lines.push('> 请先列出影响范围与回滚方案，获得明确二次确认前严禁执行上述高危动作。');
      }
      lines.push('');
    }

    if (ctx.workflowFlags.thinkOnly) {
      lines.push('> **[只分析不动手模式]** 本轮仅输出根因/方案与风险权衡，不要直接修改任何代码文件。');
      lines.push('');
    }

    if (ctx.autonomy === 'plan') {
      lines.push('> **[自治度：先给方案]** 本轮先给方案与影响评估暂不动代码，列出改动文件清单与验证计划待确认后再动手。');
      lines.push('');
    }

    lines.push('# 任务指令（言译 · ' + ctx.mode.label + '）');
    lines.push('');
    lines.push(nextSection('核心目标'));
    if (ctx.goals.length > 0) {
      for (let i = 0; i < ctx.goals.length; i += 1) {
        lines.push('- ' + ctx.goals[i]);
      }
    } else {
      lines.push('- （输入为空，请补充核心任务目标）');
    }

    if (ctx.reversals.length > 0) {
      lines.push('');
      lines.push(nextSection('已采纳的改口与撤回'));
      for (let i = 0; i < ctx.reversals.length; i += 1) {
        const rev = ctx.reversals[i];
        if (rev.type === 'replace') {
          lines.push('- 改口生效：放弃「' + rev.dropped + '」，按「' + rev.replacement + '」执行');
        } else if (rev.restored) {
          lines.push('- 撤回复活：已重新纳入本轮执行「' + rev.dropped + '」');
        } else {
          lines.push('- 明确撤回：取消「' + rev.dropped + '」，本轮不做');
        }
      }
    }

    lines.push('');
    lines.push(nextSection('技术锚点与感觉词旋钮'));
    const anchorSummary = [];
    if (ctx.anchors.files.length > 0) anchorSummary.push('文件/行号：`' + ctx.anchors.files.join('`, `') + '`');
    if (ctx.anchors.errors.length > 0) anchorSummary.push('报错信号：`' + ctx.anchors.errors.join('`, `') + '`');
    if (ctx.anchors.metrics.length > 0) anchorSummary.push('量化指标：' + ctx.anchors.metrics.join('、'));
    if (anchorSummary.length > 0) {
      for (let i = 0; i < anchorSummary.length; i += 1) {
        lines.push('- ' + anchorSummary[i]);
      }
    } else {
      lines.push('- 暂未指定文件路径或数值锚点（请按当前项目常规入口定位）');
    }

    if (ctx.feelWords.length > 0) {
      for (let i = 0; i < ctx.feelWords.length; i += 1) {
        const fw = ctx.feelWords[i];
        lines.push(
          '- 感觉词「' + fw.word + (fw.negated ? ' · 否定正向化' : '') + '」→ 旋钮 `' +
            fw.knobs.join(' / ') + '`：' + fw.direction
        );
      }
    }

    lines.push('');
    lines.push(nextSection('边界约束（禁改 / 硬限制 / 不做）'));
    lines.push('- **禁改范围**：' + (ctx.constraints.doNotTouch.length > 0 ? ctx.constraints.doNotTouch.join('、') : '仅修改与本任务直接相关的最小代码范围'));
    lines.push('- **硬性限制**：' + (ctx.constraints.hardLimits.length > 0 ? ctx.constraints.hardLimits.join('；') : '保持改动可逆、结构清晰'));
    lines.push('- **本轮不做**：' + (ctx.constraints.outOfScope.length > 0 ? ctx.constraints.outOfScope.join('；') : '不顺手重构无关模块'));

    if (ctx.conflicts.length > 0) {
      lines.push('');
      lines.push(nextSection('需求冲突与裁决'));
      for (let i = 0; i < ctx.conflicts.length; i += 1) {
        const c = ctx.conflicts[i];
        if (c.resolved) {
          lines.push('- **[已裁决] ' + c.title + '**：' + c.resolutionPhrase);
        } else {
          lines.push('- **[待确认冲突 · 禁止擅自暗删一边] ' + c.title + '**：请先让我从「' + c.left.label + ' / ' + c.right.label + ' / ' + c.hybrid.label + '」中选定方向再大改');
        }
      }
    }

    lines.push('');
    lines.push(nextSection('交付切片与验收'));
    if (ctx.autonomy === 'plan') {
      lines.push('- 交付方式：先给方案与影响评估暂不动代码，明确风险面与验证步骤，待我拍板后再实施。');
    } else if (ctx.autonomy === 'ship') {
      lines.push('- 交付方式：低风险自主拍板一次交付可运行切片与实跑验证，附带验证命令与实际运行结果。');
    } else {
      lines.push('- 交付方式：先给出最小可运行/可验证切片，附带验证命令与实际运行结果。');
    }

    return lines.join('\n');
  }

  function buildAntiGrillOutput(ctx) {
    const lines = [];
    if (ctx.redLane.triggered) {
      lines.push('**[红线止损]** 检测到高危动作：' + ctx.redLane.hits.map(function (h) { return h.label; }).join('、') + '。此项必须先列出影响面并等我显式确认，其余低风险部分可先准备方案。');
      lines.push('');
    }

    lines.push('请按 **Opt-out 反审讯协作协议** 接手这个需求：');
    if (ctx.autonomy === 'plan') {
      lines.push('- 不要用长问卷连环反问我；本轮请先给方案与影响评估暂不动代码，待我确认后再动手修改。');
      lines.push('- 先用 3 行以内说明你的默认拍板与影响评估，待确认后进入实施。');
    } else if (ctx.autonomy === 'ship') {
      lines.push('- 不要用长问卷连环反问我；低风险自主拍板一次交付可运行切片与实跑验证，我只负责否决异常项。');
      lines.push('- 除不可逆高危红线外无需暂停确认，直接落地可运行代码并附带实跑检查输出' + (ctx.workflowFlags.thinkOnly ? '（注意：原文含只分析不动手指令，请遵循最小风险原则）' : '') + '。');
    } else {
      lines.push('- 不要用长问卷连环反问我；低风险细节请直接采用合理默认值并先交付可验证切片，我只负责否决异常项。');
      lines.push('- 先用 3 行以内说明你的默认拍板，再直接进入执行' + (ctx.workflowFlags.thinkOnly ? '（注意：本轮仅分析给方案，不动代码文件）' : '') + '。');
    }
    lines.push('');
    lines.push('**我的核心意图**：' + (ctx.goals.length > 0 ? ctx.goals.join('；') : '请先帮我梳理一个最小可运行起点'));

    if (ctx.feelWords.length > 0) {
      lines.push('**主观体感已转译为可调旋钮（请勿反问我“哪里怪”）**：');
      for (let i = 0; i < ctx.feelWords.length; i += 1) {
        const fw = ctx.feelWords[i];
        lines.push('- ' + fw.word + ' → 调整 `' + fw.knobs.join(', ') + '`（' + fw.direction + '）');
      }
    }

    if (ctx.anchors.files.length > 0 || ctx.anchors.errors.length > 0 || ctx.anchors.metrics.length > 0) {
      const parts = [];
      if (ctx.anchors.files.length > 0) parts.push('文件 ' + ctx.anchors.files.join('、'));
      if (ctx.anchors.errors.length > 0) parts.push('报错 ' + ctx.anchors.errors.join('、'));
      if (ctx.anchors.metrics.length > 0) parts.push('指标 ' + ctx.anchors.metrics.join('、'));
      lines.push('**锁定锚点**：' + parts.join(' | '));
    }

    if (ctx.constraints.doNotTouch.length > 0 || ctx.constraints.hardLimits.length > 0 || ctx.constraints.outOfScope.length > 0) {
      lines.push('**严守边界**：');
      if (ctx.constraints.doNotTouch.length > 0) lines.push('- 绝对别动：' + ctx.constraints.doNotTouch.join('、'));
      if (ctx.constraints.hardLimits.length > 0) lines.push('- 硬性限制：' + ctx.constraints.hardLimits.join('；'));
      if (ctx.constraints.outOfScope.length > 0) lines.push('- 明确不做：' + ctx.constraints.outOfScope.join('；'));
    }

    if (ctx.unresolvedConflicts.length > 0) {
      lines.push('**以下冲突请显式保留并让我二选一或选折中，不要悄悄抹平**：');
      for (let i = 0; i < ctx.unresolvedConflicts.length; i += 1) {
        const c = ctx.unresolvedConflicts[i];
        lines.push('- ' + c.title + '（折中参考：' + c.hybrid.summary + '）');
      }
    } else if (ctx.conflicts.length > 0) {
      lines.push('**冲突已拍板**：' + ctx.conflicts.map(function (c) { return c.resolutionPhrase; }).join('；'));
    }

    return lines.join('\n');
  }

  function buildVibeMdOutput(ctx) {
    const rawLines = [];
    rawLines.push('# VIBE.md（意图锚点 · ' + ctx.mode.label + '）');

    const goalSummary = ctx.goals.length > 0
      ? sanitizeSingleLine(ctx.goals.join('；'), 90)
      : '待补充本轮核心目标';
    rawLines.push('- **核心目标**：' + goalSummary);

    const feelSummary = ctx.feelWords.length > 0
      ? sanitizeSingleLine(
          ctx.feelWords.map(function (f) { return f.word + '(' + f.knobs.slice(0, 2).join('/') + ')'; }).join('、'),
          90
        )
      : '以可验证、低熵、最小改动为默认基线';
    rawLines.push('- **核心体感/旋钮**：' + feelSummary);

    const anchorParts = [];
    if (ctx.anchors.files.length > 0) anchorParts.push(ctx.anchors.files.slice(0, 3).join(', '));
    if (ctx.anchors.errors.length > 0) anchorParts.push(ctx.anchors.errors.slice(0, 2).join(', '));
    if (ctx.anchors.metrics.length > 0) anchorParts.push(ctx.anchors.metrics.slice(0, 3).join(', '));
    rawLines.push('- **关键锚点**：' + sanitizeSingleLine(anchorParts.length > 0 ? anchorParts.join(' | ') : '按项目主入口定位', 90));

    rawLines.push(
      '- **已锁定（勿改坏）**：' +
        sanitizeSingleLine(
          ctx.constraints.doNotTouch.length > 0 ? ctx.constraints.doNotTouch.join('、') : '无关业务与既有公共接口',
          90
        )
    );

    rawLines.push(
      '- **硬性约束**：' +
        sanitizeSingleLine(
          ctx.constraints.hardLimits.length > 0 ? ctx.constraints.hardLimits.join('；') : '改动可逆、零不必要依赖',
          90
        )
    );

    rawLines.push(
      '- **绝对不做**：' +
        sanitizeSingleLine(
          ctx.constraints.outOfScope.length > 0 ? ctx.constraints.outOfScope.join('；') : '本轮不扩 scope、不顺手重构无关模块',
          90
        )
    );

    if (ctx.conflicts.length > 0) {
      const conflictText = ctx.conflicts
        .map(function (c) {
          return c.resolved ? ('[已定]' + c.chosen + ':' + c[c.chosen].label) : ('[待定]' + c.title);
        })
        .join('；');
      rawLines.push('- **冲突与裁决**：' + sanitizeSingleLine(conflictText, 90));
    }

    if (ctx.redLane.triggered) {
      rawLines.push(
        '- **高危红线拦截**：' +
          sanitizeSingleLine(
            '禁止静默执行 ' + ctx.redLane.hits.map(function (h) { return h.label; }).join('、') + '，必须先确认',
            90
          )
      );
    }

    let sliceGoal = ctx.workflowFlags.thinkOnly
      ? '仅输出方案分析，不动代码文件'
      : '交付最小可验证切片并附带通过的检查结果';
    if (ctx.autonomy === 'plan') {
      sliceGoal = '先给方案与影响评估暂不动代码，待确认后实施';
    } else if (ctx.autonomy === 'ship') {
      sliceGoal = '低风险自主拍板一次交付可运行切片与实跑验证';
    }

    rawLines.push(
      '- **当前切片目标**：' +
        sanitizeSingleLine(sliceGoal, 90)
    );

    // 绝对硬保险：过滤空行 + 严格截断至 <= 10 行
    const nonEmpty = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const single = sanitizeSingleLine(rawLines[i], 140);
      if (single) nonEmpty.push(single);
      if (nonEmpty.length === 10) break;
    }

    return {
      text: nonEmpty.join('\n'),
      lineCount: nonEmpty.length,
    };
  }

  // ========== Step 11: O(N) Int32Array 零重叠原位 X 光解剖区间（xraySpans） ==========

  const XRAY_PRIORITY = Object.freeze({
    plain: 0,
    filler: 1,
    anchor: 2,
    feel: 3,
    constraint: 4,
    reversal: 5,
    conflict: 6,
    red_lane: 7,
  });

  function splitSentencesWithOffsets(text) {
    const out = [];
    let start = 0;
    const len = text.length;
    for (let i = 0; i < len; i += 1) {
      const ch = text[i];
      if (ch === '。' || ch === '！' || ch === '!' || ch === '？' || ch === '?' || ch === '\n' || ch === '；' || ch === ';') {
        let s = start;
        let e = i;
        while (s < e && /\s/.test(text[s])) s += 1;
        while (e > s && /\s/.test(text[e - 1])) e -= 1;
        if (e > s) {
          out.push({ start: s, end: e, text: text.slice(s, e), isQuestion: ch === '？' || ch === '?' });
        }
        start = i + 1;
      }
    }
    let ts = start;
    let te = len;
    while (ts < te && /\s/.test(text[ts])) ts += 1;
    while (te > ts && /\s/.test(text[te - 1])) te -= 1;
    if (te > ts) {
      out.push({ start: ts, end: te, text: text.slice(ts, te), isQuestion: false });
    }
    return out;
  }

  function splitSubClausesWithOffsets(text, baseOffset) {
    const out = [];
    let start = 0;
    const len = text.length;
    for (let i = 0; i < len; i += 1) {
      const ch = text[i];
      if (ch === '，' || ch === ',') {
        let s = start;
        let e = i;
        while (s < e && /\s/.test(text[s])) s += 1;
        while (e > s && /\s/.test(text[e - 1])) e -= 1;
        if (e > s) {
          out.push({ start: baseOffset + s, end: baseOffset + e, text: text.slice(s, e) });
        }
        start = i + 1;
      }
    }
    let ts = start;
    let te = len;
    while (ts < te && /\s/.test(text[ts])) ts += 1;
    while (te > ts && /\s/.test(text[te - 1])) te -= 1;
    if (te > ts) {
      out.push({ start: baseOffset + ts, end: baseOffset + te, text: text.slice(ts, te) });
    }
    return out;
  }

  function buildXraySpans(normalized, workText, truncated, ctx) {
    if (!normalized || normalized.length === 0) {
      return [];
    }

    const N = workText.length;
    const kindArr = new Int32Array(N);
    const spanIdArr = new Int32Array(N);
    const spanRegistry = [null]; // 0 = plain

    function paintAtomic(start, end, priority, kind, meta) {
      const s = start < 0 ? 0 : start;
      const e = end > N ? N : end;
      if (s >= e) return false;
      for (let i = s; i < e; i += 1) {
        if (kindArr[i] !== 0) return false;
      }
      const id = spanRegistry.length;
      spanRegistry.push({ kind: kind, meta: meta });
      for (let i = s; i < e; i += 1) {
        kindArr[i] = priority;
        spanIdArr[i] = id;
      }
      return true;
    }

    function paintSegment(start, end, priority, kind, meta) {
      const s = start < 0 ? 0 : start;
      const e = end > N ? N : end;
      if (s >= e) return false;
      let anyZero = false;
      for (let i = s; i < e; i += 1) {
        if (kindArr[i] === 0) {
          anyZero = true;
          break;
        }
      }
      if (!anyZero) return false;
      const id = spanRegistry.length;
      spanRegistry.push({ kind: kind, meta: meta });
      for (let i = s; i < e; i += 1) {
        if (kindArr[i] === 0) {
          kindArr[i] = priority;
          spanIdArr[i] = id;
        }
      }
      return true;
    }

    // ---- Priority 7: red_lane (atomic) ----
    const hasDocContext = DOC_CONTEXT_RE.test(workText);
    const hasExecInGlobal = EXEC_INTENT_RE.test(workText);
    const negatedRedMatches = [];

    for (let i = 0; i < RED_LANE_SPECS.length; i += 1) {
      const spec = RED_LANE_SPECS[i];
      spec.re.lastIndex = 0;
      let m;
      while ((m = spec.re.exec(workText)) !== null) {
        const idx = m.index;
        const end = idx + m[0].length;
        if (isDirectlyNegated(workText, idx)) {
          negatedRedMatches.push({ index: idx, end: end, label: spec.label });
          continue;
        }
        const clauseStart = findClauseStart(workText, idx);
        const clauseEnd = findClauseEnd(workText, end);
        const clause = workText.slice(clauseStart, clauseEnd);
        if (hasDocContext && !EXEC_INTENT_RE.test(clause) && !hasExecInGlobal) {
          continue;
        }
        paintAtomic(idx, end, XRAY_PRIORITY.red_lane, 'red_lane', {
          label: spec.label,
          bypassBlocked: Boolean(ctx.redLane && ctx.redLane.bypassBlocked),
        });
      }
    }

    // ---- Priority 6: conflict (atomic) ----
    const activeConflictMap = Object.create(null);
    for (let i = 0; i < ctx.conflicts.length; i += 1) {
      activeConflictMap[ctx.conflicts[i].id] = ctx.conflicts[i];
    }
    for (let i = 0; i < CONFLICT_SPECS.length; i += 1) {
      const spec = CONFLICT_SPECS[i];
      const active = activeConflictMap[spec.id];
      if (!active) continue;

      for (let p = 0; p < spec.leftPatterns.length; p += 1) {
        const re = spec.leftPatterns[p];
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(workText)) !== null) {
          if (isDirectlyNegated(workText, m.index)) continue;
          paintAtomic(m.index, m.index + m[0].length, XRAY_PRIORITY.conflict, 'conflict', {
            conflictId: active.id,
            side: 'left',
            title: active.title,
            resolved: active.resolved,
            chosen: active.chosen,
          });
        }
      }
      for (let p = 0; p < spec.rightPatterns.length; p += 1) {
        const re = spec.rightPatterns[p];
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(workText)) !== null) {
          if (isDirectlyNegated(workText, m.index)) continue;
          paintAtomic(m.index, m.index + m[0].length, XRAY_PRIORITY.conflict, 'conflict', {
            conflictId: active.id,
            side: 'right',
            title: active.title,
            resolved: active.resolved,
            chosen: active.chosen,
          });
        }
      }
    }

    // ---- Priority 5: reversal (segment) ----
    // 构造与 workText 1:1 等长的掩码副本：将反引号代码段内部字符占位为非标点字符，避免代码内逗号/分号误切断句子
    let reversalScanText = workText;
    const codeSegsForMask = ctx.anchorsRaw && ctx.anchorsRaw._codeSegments;
    if (codeSegsForMask && codeSegsForMask.length > 0) {
      const parts = [];
      let maskCursor = 0;
      for (let i = 0; i < codeSegsForMask.length; i += 1) {
        const seg = codeSegsForMask[i];
        if (seg.start > maskCursor) {
          parts.push(workText.slice(maskCursor, seg.start));
        }
        parts.push('X'.repeat(seg.end - seg.start));
        maskCursor = seg.end;
      }
      if (maskCursor < workText.length) {
        parts.push(workText.slice(maskCursor));
      }
      reversalScanText = parts.join('');
    }

    const sentences = splitSentencesWithOffsets(reversalScanText);
    for (let sIdx = 0; sIdx < sentences.length; sIdx += 1) {
      const sent = sentences[sIdx];
      let searchOffset = 0;

      // 5a. replace
      for (let guard = 0; guard < 6 && searchOffset < sent.text.length; guard += 1) {
        const sliceText = sent.text.slice(searchOffset);
        let matchedRule = null;
        let rm = null;
        for (let pIdx = 0; pIdx < REVERSAL_REPLACE_PATTERNS.length; pIdx += 1) {
          const candidate = REVERSAL_REPLACE_PATTERNS[pIdx];
          if (candidate.isSoftHaishi && (sent.isQuestion || CHOICE_QUESTION_RE.test(sliceText))) {
            continue;
          }
          const hit = candidate.re.exec(sliceText);
          if (hit) {
            matchedRule = candidate;
            rm = hit;
            break;
          }
        }
        if (!rm || !matchedRule) break;

        const fullHit = rm[0];
        if (fullHit.indexOf('算了') !== -1 && !REVERSAL_SUANLE_RE.test(fullHit)) {
          searchOffset += rm.index + fullHit.length;
          continue;
        }

        const absStart = sent.start + searchOffset + rm.index;
        const absEnd = absStart + fullHit.length;
        const origDropped = workText.slice(absStart, absStart + rm[1].length).trim();
        const origReplacement = workText.slice(absEnd - rm[2].length, absEnd).trim();
        const droppedClean = stripNoiseFromClause(origDropped, [], false);
        const replacementClean = stripNoiseFromClause(origReplacement, [], false);

        paintSegment(absStart, absEnd, XRAY_PRIORITY.reversal, 'reversal', {
          type: 'replace',
          key: droppedClean,
          dropped: droppedClean,
          scopeName: null,
          restorable: false,
          restored: false,
          trigger: matchedRule.trigger,
          replacement: replacementClean,
        });

        searchOffset += rm.index + fullHit.length;
      }

      // 5b. withdraw
      const subClauses = splitSubClausesWithOffsets(sent.text, sent.start);
      for (let cIdx = 0; cIdx < subClauses.length; cIdx += 1) {
        const sub = subClauses[cIdx];
        for (let rIdx = 0; rIdx < REVERSAL_WITHDRAW_PATTERNS.length; rIdx += 1) {
          const wRule = REVERSAL_WITHDRAW_PATTERNS[rIdx];
          const wm = wRule.re.exec(sub.text);
          if (!wm) continue;

          const absStart = sub.start + wm.index;
          const absEnd = absStart + wm[0].length;
          const origPrefix = workText.slice(absStart, absStart + wm[1].length).trim();
          const droppedClean = stripNoiseFromClause(origPrefix, [], false);
          if (wRule.requireMid && droppedClean.length < 2) {
            continue;
          }
          if (!droppedClean) continue;

          // 若该匹配位置已被上面的 replace 标记，则不重复标为 withdraw
          if (absStart < N && kindArr[absStart] === XRAY_PRIORITY.reversal) {
            break;
          }

          const scopeName = extractDroppedScopeName(droppedClean);
          const revKey = scopeName || droppedClean;
          const isRestored = Boolean(
            ctx.restoredSet && (ctx.restoredSet[droppedClean] || (scopeName && ctx.restoredSet[scopeName]))
          );

          paintSegment(absStart, absEnd, XRAY_PRIORITY.reversal, 'reversal', {
            type: 'withdraw',
            key: revKey,
            dropped: droppedClean,
            scopeName: scopeName,
            restorable: true,
            restored: isRestored,
            trigger: wRule.trigger,
            replacement: null,
          });
          break;
        }
      }
    }

    // ---- Priority 4: constraint (segment) ----
    const dntRe = /(?:千万|绝对)?(?:别动|不要动|勿动|不要改|别改|别碰|不要碰|不要修改|别修改)\s*([^\n，,。！？!?；;]{2,24})/g;
    let cm;
    while ((cm = dntRe.exec(workText)) !== null) {
      let target = cm[1].trim().replace(/(?:了|啊|呀|哈|吧|哦)$/, '').trim();
      if (!target || target === '代码' || target === '文件' || DO_NOT_TOUCH_NOISE_RE.test(target) || /^成|^为/.test(target)) {
        continue;
      }
      paintSegment(cm.index, cm.index + cm[0].length, XRAY_PRIORITY.constraint, 'constraint', {
        subtype: 'doNotTouch',
        target: target,
        label: '禁改：' + target,
      });
    }

    const noDepRe = /(?:(?:不要|别|禁止|严禁|勿)(?:引入|安装|装|使用|用)|(?:不用|无需)(?:引入|安装|装|使用)?)\s*([A-Za-z0-9_.+-]{2,24}|[\u4e00-\u9fa5A-Za-z0-9_-]{2,16}(?:框架|组件库|依赖|库|包))/g;
    while ((cm = noDepRe.exec(workText)) !== null) {
      const dep = cm[1].trim();
      if (!dep || DO_NOT_TOUCH_NOISE_RE.test(dep)) continue;
      paintSegment(cm.index, cm.index + cm[0].length, XRAY_PRIORITY.constraint, 'constraint', {
        subtype: 'hardLimit',
        target: dep,
        label: '不要引入 ' + dep,
      });
    }

    const zeroDepRe = /零依赖|无外部依赖|纯原生/g;
    while ((cm = zeroDepRe.exec(workText)) !== null) {
      if (isDirectlyNegated(workText, cm.index)) continue;
      paintSegment(cm.index, cm.index + cm[0].length, XRAY_PRIORITY.constraint, 'constraint', {
        subtype: 'hardLimit',
        target: cm[0],
        label: '保持零外部依赖',
      });
    }

    const compatRe = /(?:不要破坏|不能破坏|保持|确保)(?:旧版|旧接口|向后|向下)?兼容(?:旧版|旧接口|旧数据)?/g;
    while ((cm = compatRe.exec(workText)) !== null) {
      paintSegment(cm.index, cm.index + cm[0].length, XRAY_PRIORITY.constraint, 'constraint', {
        subtype: 'hardLimit',
        target: cm[0].trim(),
        label: cm[0].trim(),
      });
    }

    const offlineRe = /纯?离线|完全本地|断网可用|不联网/g;
    while ((cm = offlineRe.exec(workText)) !== null) {
      if (isDirectlyNegated(workText, cm.index)) continue;
      paintSegment(cm.index, cm.index + cm[0].length, XRAY_PRIORITY.constraint, 'constraint', {
        subtype: 'hardLimit',
        target: cm[0],
        label: '保持纯离线本地可用',
      });
    }

    for (let i = 0; i < negatedRedMatches.length; i += 1) {
      const nr = negatedRedMatches[i];
      const clauseStart = findClauseStart(workText, nr.index);
      const prefixStart = Math.max(clauseStart, nr.index - 12);
      const prefix = workText.slice(prefixStart, nr.index);
      const zhM = ZH_DIRECT_NEG_RE.exec(prefix);
      const enM = !zhM ? EN_DIRECT_NEG_RE.exec(prefix) : null;
      const negStart = zhM ? (prefixStart + zhM.index) : (enM ? (prefixStart + enM.index) : nr.index);
      paintSegment(negStart, nr.end, XRAY_PRIORITY.constraint, 'constraint', {
        subtype: 'hardLimit',
        target: nr.label,
        label: '严禁高危：' + nr.label,
      });
    }

    // ---- Priority 3: feel (atomic) ----
    for (let i = 0; i < FEEL_WORD_SPECS.length; i += 1) {
      const spec = FEEL_WORD_SPECS[i];
      spec.re.lastIndex = 0;
      let fm;
      while ((fm = spec.re.exec(workText)) !== null) {
        const matched = fm[0];
        let negated = isDirectlyNegated(workText, fm.index);
        if (spec.id === 'responsive' && matched === '不跟手') {
          negated = false;
        }
        const override = (ctx.feelOverridesMap && ctx.feelOverridesMap[spec.id]) || 'default';
        const baseDirection = negated ? spec.negatedDirection : spec.direction;
        const effectiveDirection = applyFeelOverrideDirection(baseDirection, override);
        paintAtomic(fm.index, fm.index + matched.length, XRAY_PRIORITY.feel, 'feel', {
          id: spec.id,
          word: spec.word,
          domain: spec.domain,
          negated: negated,
          knobs: spec.knobs.slice(),
          override: override,
          direction: effectiveDirection,
        });
      }
    }

    // ---- Priority 2: anchor (atomic) ----
    const anchorsRaw = ctx.anchorsRaw;
    if (anchorsRaw) {
      for (let i = 0; i < anchorsRaw._codeSegments.length; i += 1) {
        const seg = anchorsRaw._codeSegments[i];
        paintAtomic(seg.start, seg.end, XRAY_PRIORITY.anchor, 'anchor', { subtype: 'code' });
      }
      for (let i = 0; i < anchorsRaw._fileSpans.length; i += 1) {
        const sp = anchorsRaw._fileSpans[i];
        paintAtomic(sp.start, sp.end, XRAY_PRIORITY.anchor, 'anchor', { subtype: 'file' });
      }
      for (let i = 0; i < anchorsRaw._errorSpans.length; i += 1) {
        const sp = anchorsRaw._errorSpans[i];
        paintAtomic(sp.start, sp.end, XRAY_PRIORITY.anchor, 'anchor', { subtype: 'error' });
      }
      for (let i = 0; i < anchorsRaw._metricSpans.length; i += 1) {
        const sp = anchorsRaw._metricSpans[i];
        paintAtomic(sp.start, sp.end, XRAY_PRIORITY.anchor, 'anchor', { subtype: 'metric' });
      }
    }

    // ---- Priority 1: filler (atomic) ----
    for (let i = 0; i < NOISE_PHRASES.length; i += 1) {
      const phrase = NOISE_PHRASES[i];
      if (phrase.length <= 1) continue;
      let pos = workText.indexOf(phrase, 0);
      while (pos !== -1) {
        paintAtomic(pos, pos + phrase.length, XRAY_PRIORITY.filler, 'filler', { phrase: phrase });
        pos = workText.indexOf(phrase, pos + phrase.length);
      }
    }
    SINGLE_FILLER_RE.lastIndex = 0;
    let sfm;
    while ((sfm = SINGLE_FILLER_RE.exec(workText)) !== null) {
      paintAtomic(sfm.index, sfm.index + sfm[0].length, XRAY_PRIORITY.filler, 'filler', { phrase: sfm[0] });
    }

    // ---- Coalesce O(N) into contiguous non-overlapping spans ----
    const spans = [];
    let cursor = 0;
    while (cursor < N) {
      const sid = spanIdArr[cursor];
      let end = cursor + 1;
      while (end < N && spanIdArr[end] === sid) {
        end += 1;
      }
      if (sid === 0) {
        spans.push({
          kind: 'plain',
          start: cursor,
          end: end,
          text: workText.slice(cursor, end),
          meta: null,
        });
      } else {
        const reg = spanRegistry[sid];
        spans.push({
          kind: reg.kind,
          start: cursor,
          end: end,
          text: workText.slice(cursor, end),
          meta: reg.meta,
        });
      }
      cursor = end;
    }

    if (truncated && normalized.length > workText.length) {
      spans.push({
        kind: 'plain',
        start: workText.length,
        end: normalized.length,
        text: normalized.slice(workText.length),
        meta: { truncated: true },
      });
    }

    return spans;
  }

  // ========== 主入口：compile(rawText, options) ==========

  function compile(rawText, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const requestedMode = typeof opts.mode === 'string' ? opts.mode : 'auto';
    const safeResolutions = sanitizeResolutions(opts.resolutions);
    const resolvedAutonomy = sanitizeAutonomy(opts.autonomy);
    const restoredSet = sanitizeRestoredReversals(opts.restoredReversals);
    const feelOverridesMap = sanitizeFeelOverrides(opts.feelOverrides);
    const rationale = [];

    const rawStr = typeof rawText === 'string' ? rawText : '';
    const normalized = rawStr.replace(/\r\n?/g, '\n');
    const rawLength = normalized.length;

    // 1. 截断前先对完整文本（上限 64KB）扫工作流标志与 Red Lane，防止中段掩埋高危
    let preScanEnd = normalized.length > MAX_RED_LANE_SCAN_CHARS ? MAX_RED_LANE_SCAN_CHARS : normalized.length;
    if (preScanEnd < normalized.length) {
      const preLast = normalized.charCodeAt(preScanEnd - 1);
      if (preLast >= 0xd800 && preLast <= 0xdbff) preScanEnd -= 1;
    }
    const preScanText = preScanEnd < normalized.length ? normalized.slice(0, preScanEnd) : normalized;

    const workflowFlags = extractWorkflowFlags(preScanText, rationale);
    const redLane = scanRedLane(preScanText, workflowFlags.fastLane, rationale);

    if (resolvedAutonomy === 'plan') {
      rationale.push('自治度设为「先给方案 (plan)」：本轮仅输出方案与影响评估，暂不修改代码');
    } else if (resolvedAutonomy === 'ship') {
      if (redLane.triggered) {
        redLane.bypassBlocked = true;
        rationale.push('自治度设为「极速出切片 (ship)」，但命中 Red Lane 高危红线：已强制保持门控拦截，不可绕过二次确认');
      } else {
        rationale.push('自治度设为「极速出切片 (ship)」：低风险细节自主拍板，一次交付可运行切片与实跑验证');
      }
    }

    let workText = normalized;
    let truncated = false;
    if (normalized.length > MAX_INPUT_CHARS) {
      let cut = MAX_INPUT_CHARS;
      const lastCode = normalized.charCodeAt(cut - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        cut -= 1;
      }
      workText = normalized.slice(0, cut);
      truncated = true;
      rationale.push(
        '输入长度 ' + rawLength + ' 字符超过安全上限 ' + MAX_INPUT_CHARS +
          '，已安全截断编译（截断前已对前 ' + preScanText.length + ' 字符完成 Red Lane 高危预扫）'
      );
    }

    // 2. 锚点提取
    const anchorsRaw = extractAnchors(workText);
    const anchors = {
      files: anchorsRaw.files,
      errors: anchorsRaw.errors,
      metrics: anchorsRaw.metrics,
      codeBlocks: anchorsRaw.codeBlocks,
    };

    // 3. 模式识别
    const mode = detectMode(workText, requestedMode, anchors, rationale);

    // 4. 口水清理 + 自我推翻（含复活撤回项）
    const revResult = processTextAndReversals(workText, restoredSet, rationale);

    // 5. 感觉词转译（含四档覆盖）
    const feelResult = extractFeelWords(workText, feelOverridesMap, rationale);
    const feelWords = feelResult.feelWords;
    const ignoredFeelWords = feelResult.ignoredFeelWords;

    // 6. 边界与约束
    const constraints = extractConstraints(
      workText,
      revResult.withdrawnOutOfScope,
      redLane.negatedSafe,
      rationale
    );

    // 7. 9 组否定感知冲突 + 一键裁决
    const conflictResult = detectConflicts(workText, safeResolutions, constraints, rationale);

    // 8. 目标提炼
    const goals = extractGoals(revResult.cleanedSentences, revResult.reversals);

    // 9. 清晰度评分 + 定制补全芯片
    const scoreData = computeClarity(
      workText,
      mode.resolved,
      goals,
      anchors,
      feelWords,
      constraints,
      conflictResult.unresolvedConflicts,
      redLane
    );

    // 10. 3 套输出体裁
    const ctx = {
      mode: mode,
      autonomy: resolvedAutonomy,
      goals: goals,
      anchors: anchors,
      feelWords: feelWords,
      reversals: revResult.reversals,
      constraints: constraints,
      conflicts: conflictResult.conflicts,
      unresolvedConflicts: conflictResult.unresolvedConflicts,
      redLane: redLane,
      workflowFlags: workflowFlags,
    };

    const directOut = buildDirectOutput(ctx);
    const antigrillOut = buildAntiGrillOutput(ctx);
    const vibeMdObj = buildVibeMdOutput(ctx);

    // 11. 原位 X 光解剖区间
    const xraySpans = buildXraySpans(normalized, workText, truncated, {
      anchorsRaw: anchorsRaw,
      redLane: redLane,
      conflicts: conflictResult.conflicts,
      restoredSet: restoredSet,
      feelOverridesMap: feelOverridesMap,
    });

    return {
      version: VERSION,
      autonomy: resolvedAutonomy,
      input: {
        raw: rawStr,
        normalized: normalized,
        cleaned: revResult.cleaned,
        length: rawLength,
        truncated: truncated,
        maxChars: MAX_INPUT_CHARS,
      },
      mode: mode,
      parsed: {
        goals: goals,
        anchors: anchors,
        feelWords: feelWords,
        ignoredFeelWords: ignoredFeelWords,
        reversals: revResult.reversals,
        noiseRemoved: revResult.noiseRemoved,
        constraints: constraints,
        workflowFlags: workflowFlags,
      },
      conflicts: conflictResult.conflicts,
      unresolvedConflicts: conflictResult.unresolvedConflicts,
      redLane: redLane,
      xraySpans: xraySpans,
      clarityScore: scoreData.clarityScore,
      entropyScore: scoreData.clarityScore,
      projectedScore: scoreData.projectedScore,
      scoreBreakdown: scoreData.scoreBreakdown,
      missing: scoreData.missing,
      outputs: {
        direct: directOut,
        antigrill: antigrillOut,
        vibeMd: vibeMdObj.text,
        vibeMdLineCount: vibeMdObj.lineCount,
      },
      rationale: rationale,
    };
  }

  const META = {
    version: VERSION,
    name: '言译｜口喷到 Agent 高熵指令编译器',
    maxInputChars: MAX_INPUT_CHARS,
    maxRedLaneScanChars: MAX_RED_LANE_SCAN_CHARS,
    modes: MODE_META,
    outputFormats: [
      { id: 'direct', label: '直接开干版' },
      { id: 'antigrill', label: '反审讯防跑偏版' },
      { id: 'vibeMd', label: 'VIBE.md（≤10 行）' },
    ],
    feelWordsCount: FEEL_WORD_SPECS.length,
    conflictRulesCount: CONFLICT_SPECS.length,
    redLaneRulesCount: RED_LANE_SPECS.length,
    examples: EXAMPLES,
    honestBoundaries: [
      '纯本地确定性规则引擎：零联网、零大模型调用，无法替代深度业务语义推理。',
      '清晰度评分反映“目标/锚点/约束/冲突/验收”结构完备度，不直接保证 AI 一次生成零缺陷代码。',
      '高危门控覆盖 13 类常见不可逆动作，仍需人工审阅实际变更与命令。',
    ],
  };

  return {
    compile: compile,
    META: META,
    EXAMPLES: EXAMPLES,
    VERSION: VERSION,
  };
});
