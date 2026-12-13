#!/usr/bin/env node
// 工作台状态栏：平时两行。第 1 行模型、项目和分支、上下文、周额度；第 2 行时长、改动行数、配置数、工具统计。
// 有命令或子代理在跑时再往下加行。账号、标题、5 小时额度默认不占地方（见下面几个开关）。
// 零依赖；转录文件按偏移增量解析并缓存，避免长会话每次全量读取拖慢刷新。
const fs = require('fs');
const os = require('os');
const path = require('path');

// 标题：设了才显示（install.js --title 会写这个变量）
const TITLE = process.env.CC_STATUS_TITLE || '';
// 账号和套餐默认不显示；多账号切换的人可以打开：CC_STATUS_SHOW_ACCOUNT=1
const SHOW_ACCOUNT = process.env.CC_STATUS_SHOW_ACCOUNT === '1';
// 5 小时额度平时不显示，用到这个比例才出现；想一直看设 CC_STATUS_SHOW_5H=1
const SHOW_5H = process.env.CC_STATUS_SHOW_5H === '1';
const SHOW_SESSION = process.env.CC_STATUS_SHOW_SESSION === '1';
const FIVE_HOUR_WARN = 70;
const HOME = os.homedir();
// 配色原则：灰阶为主，橙色只给标题，青色只给"正在运行"，黄/红只在告警时出现。
// 只用 16 色和 256 色里两端主题都清楚的颜色；不用蓝色（Windows 终端默认主题里太暗）。
const C = { dim: '\x1b[38;5;245m', bold: '\x1b[1m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', cyan: '\x1b[36m', orange: '\x1b[38;5;208m', reset: '\x1b[0m' };
const paint = (c, s) => (c ? C[c] + s + C.reset : s);
const sep = paint('dim', ' │ ');
// 去掉颜色码后的显示宽度（中日韩字符占两格），排版时用它算一行放不放得下
const widthOf = (str) => {
  let w = 0;
  for (const ch of String(str).replace(/\x1b\[[0-9;]*m/g, '')) w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
  return w;
};
// 终端有多宽。状态栏的输出走管道，自己问不到；Claude Code 也不传。助手栏插件画界面时知道宽度，
// 会写到临时目录里（按会话分开），这里读它。读不到（没装助手栏、刚开会话）就按 80 列排：最省的排法，哪儿都放得下。
// CC_STATUS_COLUMNS 可以手动指定
function termCols(sessionId) {
  const forced = parseInt(process.env.CC_STATUS_COLUMNS || '', 10);
  if (forced > 0) return forced;
  // 直接在终端里手动跑这个脚本时，能问到
  if (process.stderr?.isTTY && process.stderr.columns) return process.stderr.columns;
  const shared = /^[\w-]+$/.test(String(sessionId || '')) ? readJSON(path.join(os.tmpdir(), `cc-statusline-cols-${sessionId}.json`)) : null;
  return shared && shared.cols > 0 ? shared.cols : 80;
}
// 从最完整的排法开始，放不下就降一档，直到放得下；都放不下用最省的那档
function fit(render, levels, budget) {
  let line = '';
  for (let lv = 0; lv <= levels; lv++) {
    line = render(lv);
    if (widthOf(line) <= budget) break;
  }
  return line;
}
// 上游字段偶尔会给出奇怪的值，只认有限的非负数
const count = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
// 中日韩字符占两格；按显示宽度截断，避免一行被长会话名撑爆
const clipW = (str, max) => {
  let w = 0, out = '';
  for (const ch of String(str)) {
    w += ch.codePointAt(0) > 0x2e7f ? 2 : 1;
    if (w > max) return out + '…';
    out += ch;
  }
  return out;
};

// claude-opus-5-5 → Opus 5.5，claude-haiku-4-5-20251001 → Haiku 4.5；认不出的原样显示
const modelName = (id) => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i.exec(id);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''}${m[4] ? ' (1M)' : ''}` : id;
};

const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

function fmtDur(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

// ---------- 转录增量解析 ----------
// 解析规则变了就加一：旧缓存整份作废，从头重新解析一次
const STATE_VERSION = 3;
function newState() {
  return { v: STATE_VERSION, offset: 0, tools: {}, pending: {}, agents: {}, bg: {}, lastCtx: 0, lastModel: '' };
}
function parseTranscript(tp) {
  // 记录文件读不了（路径是个目录、读到一半被删）不该让整条状态栏消失：当成还没有记录
  try { return readTranscript(tp); } catch { return newState(); }
}
function readTranscript(tp) {
  if (typeof tp !== 'string' || !tp || !exists(tp) || !fs.statSync(tp).isFile()) return newState();
  const cacheFile = path.join(os.tmpdir(), 'cc-statusline-' + Buffer.from(tp).toString('base64url').slice(-40) + '.json');
  let st = readJSON(cacheFile);
  if (!st || st.v !== STATE_VERSION) st = newState();
  const size = fs.statSync(tp).size;
  if (size < st.offset) st = newState(); // 文件被重写（如压缩），重新解析
  if (size > st.offset) {
    const fd = fs.openSync(tp, 'r');
    const buf = Buffer.alloc(size - st.offset);
    fs.readSync(fd, buf, 0, buf.length, st.offset);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    const lastNL = text.lastIndexOf('\n');
    if (lastNL >= 0) {
      for (const line of text.slice(0, lastNL).split('\n')) {
        if (!line.trim()) continue;
        let d; try { d = JSON.parse(line); } catch { continue; }
        ingest(st, d);
      }
      st.offset += Buffer.byteLength(text.slice(0, lastNL + 1), 'utf8');
    }
    try { fs.writeFileSync(cacheFile, JSON.stringify(st)); } catch {}
  }
  return st;
}
function ingest(st, d) {
  const m = d.message;
  // 后台命令跑完（或失败、被停）会带着任务号发一条通知回来：从"还在跑"里去掉。
  // 通知有三种落法：排进队列（queue-operation）、作为附件（queued_command）、直接当一条用户消息。
  // 只认这三处、且"通知"后面紧跟任务号的：工具返回的文件内容里也可能恰好出现这几个字
  // 用户消息的内容有时是一组文字块：只看文字块，工具返回的那种块不看
  const said = d.type === 'user' ? (Array.isArray(m?.content) ? m.content.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : m?.content) : '';
  const notice = d.type === 'queue-operation' ? d.content : d.type === 'attachment' ? d.attachment?.prompt : said;
  if (typeof notice === 'string' && notice.includes('<task-notification>')) {
    for (const hit of notice.matchAll(/<task-notification>\s*<task-id>([^<\s]+)<\/task-id>/g)) delete st.bg[hit[1]];
  }
  // Claude Code 关掉重开（或恢复会话）：之前的后台命令和没等到结果的工具都随进程没了，不会再有结束通知。
  // 压缩上下文（SessionStart:compact）不算，进程还是那个
  if (d.type === 'attachment' && /^SessionStart:(startup|resume)/.test(d.attachment?.hookName || '')) { st.bg = {}; st.pending = {}; }
  if (!m) return;
  // 后台子代理完成时会以 task-notification 形式回到主会话
  if (d.type === 'user' && typeof m.content === 'string' && m.content.includes('task-notification')) {
    const open = Object.values(st.agents).filter((a) => !a.done);
    const hit = open.find((a) => a.desc && m.content.includes(a.desc)) || open[0];
    if (hit) hit.done = true;
    return;
  }
  if (!Array.isArray(m.content)) return;
  const ts = Date.parse(d.timestamp) || Date.now();
  if (d.type === 'assistant') {
    const u = m.usage;
    if (u && !d.isSidechain) {
      st.lastCtx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
    // 实际回答的模型以回复记录为准：限流降级等情况下，会和会话默认模型不同。<synthetic> 是本地生成的报错提示，不算
    if (!d.isSidechain && m.model && m.model !== '<synthetic>') st.lastModel = m.model;
    for (const b of m.content) {
      if (b.type !== 'tool_use' || d.isSidechain) continue;
      const inp = b.input || {};
      if (b.name === 'Agent' || b.name === 'Task') {
        st.agents[b.id] = { type: inp.subagent_type || 'general-purpose', model: inp.model || '', desc: inp.description || '', start: ts, done: false };
      } else {
        st.pending[b.id] = { name: b.name, desc: inp.description || inp.command || inp.file_path || inp.pattern || '', start: ts, bg: !!inp.run_in_background };
        // 手动停掉的后台命令不会再有"跑完"的通知：记下要停哪个，等"停成了"的结果回来再去掉（停失败的还在跑）
        if (/^(TaskStop|KillShell|KillBash)$/.test(b.name)) st.pending[b.id].stop = inp.task_id || inp.shell_id || inp.bash_id || '';
      }
    }
  } else if (d.type === 'user') {
    for (const b of m.content) {
      if (b.type !== 'tool_result') continue;
      const p = st.pending[b.tool_use_id];
      if (p) {
        const k = p.name.startsWith('mcp__') ? 'MCP' : p.name;
        const t = st.tools[k] || (st.tools[k] = { ok: 0, err: 0 });
        b.is_error ? t.err++ : t.ok++;
        // 后台命令这时只是"已启动"：按返回里的任务号记下，等结束通知来了再去掉
        const started = p.bg && !b.is_error && /with ID:\s*([A-Za-z0-9_-]+)/.exec(JSON.stringify(b.content || ''));
        if (started) st.bg[started[1]] = { desc: p.desc, start: ts };
        if (p.stop && !b.is_error) delete st.bg[p.stop];
        delete st.pending[b.tool_use_id];
      }
      const a = st.agents[b.tool_use_id];
      if (a) {
        // 后台子代理会立刻返回"已启动"，真正完成看后续通知；这里按返回内容粗判
        const txt = JSON.stringify(b.content || '');
        a.done = !/background|后台|running/i.test(txt) || !!b.is_error;
        a.end = ts;
      }
    }
  }
  for (const a of Object.values(st.agents)) {
    if (!a.done && Date.now() - a.start > 3 * 3600e3) a.done = true; // 兜底，防止僵尸项常驻
  }
}

// ---------- 额度 ----------
// 有的刷新里输入不带 rate_limits（刚开会话、提交被钩子拦下之后），这一段会忽隐忽现。
// 额度是账号级的，各会话共用一份缓存，缺的时候用几分钟内看到的那份顶上；窗口已经重置的不再信
const RL_CACHE = path.join(os.tmpdir(), 'cc-statusline-rate-limits.json');
const RL_MAX_AGE = 600;
function rateLimits(rl) {
  const now = Date.now() / 1000;
  // 重置时间可能是秒、毫秒或 ISO 字符串，统一成秒再比
  const secs = (ts) => {
    const n = Number(ts);
    const v = typeof ts === 'string' && !Number.isFinite(n) ? Date.parse(ts) / 1000 : n > 1e11 ? n / 1000 : n;
    return Number.isFinite(v) ? v : 0;
  };
  // 空对象不算有数据：不拿它冲掉刚才还好好的缓存
  if (rl && (rl.five_hour || rl.seven_day)) {
    const prev = readJSON(RL_CACHE);
    if (!prev || JSON.stringify(prev.rl) !== JSON.stringify(rl) || now - prev.at > RL_MAX_AGE / 2) {
      try { fs.writeFileSync(RL_CACHE, JSON.stringify({ rl, at: now })); } catch {}
    }
    return rl;
  }
  const c = readJSON(RL_CACHE);
  if (!c || !c.rl || now - c.at > RL_MAX_AGE) return null;
  const live = {};
  for (const k of ['five_hour', 'seven_day']) {
    const w = c.rl[k];
    if (w && (!w.resets_at || secs(w.resets_at) > now)) live[k] = w;
  }
  return Object.keys(live).length ? live : null;
}

// ---------- 仓库 ----------
// 找到仓库根和真正的 .git 目录。在仓库的子目录里开的会话：往上找到有 .git 的那一层（最多 8 层）
function gitDir(start) {
  try {
    let root = start;
    for (let i = 0; i < 8 && !fs.existsSync(path.join(root, '.git')); i++) {
      const up = path.dirname(root);
      if (up === root) return null;
      root = up;
    }
    let git = path.join(root, '.git');
    // 工作树和子模块里 .git 是一个写着真实位置的文件
    if (fs.statSync(git).isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(git, 'utf8'));
      if (!m) return null;
      git = path.resolve(root, m[1].trim());
    }
    return { root, git };
  } catch { return null; }
}

// 当前分支只读 .git/HEAD，不起 git 进程：状态栏每秒刷新好几次，起进程太贵
function gitBranch(repo) {
  try {
    const head = fs.readFileSync(path.join(repo.git, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return ref ? ref[1] : head.slice(0, 7); // 游离状态显示短提交号
  } catch { return ''; }
}

// 有没有没收尾的：几个提交没推、几个文件没提交。这要起 git 进程，所以结果缓存 15 秒；
// HEAD、暂存区、提交记录有变化（刚提交、刚暂存）就马上重算。查不出来（不是真仓库、仓库太大超时）缓存久一点，不反复去撞
const GIT_TTL = 15, GIT_FAIL_TTL = 300, GIT_TIMEOUT_MS = 1500;
function gitWork(repo) {
  const mtime = (f) => { try { return Math.round(fs.statSync(path.join(repo.git, f)).mtimeMs); } catch { return 0; } };
  const stamp = [mtime('HEAD'), mtime('index'), mtime(path.join('logs', 'HEAD'))].join('.');
  const cacheFile = path.join(os.tmpdir(), 'cc-statusline-git-' + Buffer.from(repo.root).toString('base64url').slice(-40) + '.json');
  const now = Date.now() / 1000;
  const c = readJSON(cacheFile);
  if (c && c.stamp === stamp && now - c.at < (c.ok ? GIT_TTL : GIT_FAIL_TTL)) return c.ok ? c : null;
  // 用到的时候才加载：不在仓库里的会话根本不需要起进程
  const { spawnSync } = require('child_process');
  // GIT_OPTIONAL_LOCKS=0：只是看一眼，不去占仓库的锁，免得挡住正在跑的 git 命令
  // 两条命令合用一份时间：状态栏是同步等的，先保住"有没有没提交的"，剩的时间不够就不数增删行了
  const began = Date.now();
  const left = () => GIT_TIMEOUT_MS - (Date.now() - began);
  const git = (...args) => spawnSync('git', ['-C', repo.root, ...args], { encoding: 'utf8', timeout: Math.max(1, left()), windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  const out = { at: now, stamp, ok: false, ahead: 0, dirty: 0, added: 0, removed: 0, noUpstream: false };
  const st = git('status', '--porcelain=v2', '--branch');
  if (st.status === 0 && typeof st.stdout === 'string') {
    out.ok = true;
    let head = '', upstream = '';
    for (const line of st.stdout.split('\n')) {
      const ab = /^# branch\.ab \+(\d+) -\d+/.exec(line);
      if (ab) out.ahead = Number(ab[1]);
      else if (line.startsWith('# branch.head ')) head = line.slice(14).trim();
      else if (line.startsWith('# branch.upstream ')) upstream = line.slice(18).trim();
      else if (line && !line.startsWith('#')) out.dirty++;
    }
    // 配了远端、这个分支却没有上游：提交从没推过，但数不出"几个没推"，要和"0 个没推"分开说。
    // 压根没配远端的本地仓库没什么可推的，不提
    let hasRemote = false;
    try { hasRemote = /^\[remote "/m.test(fs.readFileSync(path.join(repo.git, 'config'), 'utf8')); } catch {}
    out.noUpstream = hasRemote && !upstream && !!head && head !== '(detached)';
    if (out.dirty && left() > 300) {
      const diff = git('diff', 'HEAD', '--shortstat');
      const text = diff.status === 0 ? String(diff.stdout) : '';
      out.added = Number(/(\d+) insertion/.exec(text)?.[1] || 0);
      out.removed = Number(/(\d+) deletion/.exec(text)?.[1] || 0);
    }
  }
  try { fs.writeFileSync(cacheFile, JSON.stringify(out)); } catch {}
  return out.ok ? out : null;
}

// ---------- 配置计数 ----------
// 配置文件是手写的，形状不一定对：不是数组的跳过，不让一处写错拖垮整条状态栏
function countHooks(table) {
  let n = 0;
  for (const arr of Object.values(table && typeof table === 'object' ? table : {})) {
    for (const h of Array.isArray(arr) ? arr : []) n += Array.isArray(h?.hooks) ? h.hooks.length : 0;
  }
  return n;
}
function countConfig(cwd, projectDir) {
  let md = 0, mcp = 0, hooks = 0;
  const dirs = [...new Set([projectDir, cwd].filter(Boolean))];
  const mdFiles = [path.join(HOME, '.claude', 'CLAUDE.md'), ...dirs.flatMap((d) => [path.join(d, 'CLAUDE.md'), path.join(d, 'CLAUDE.local.md'), path.join(d, '.claude', 'CLAUDE.md')])];
  for (const p of new Set(mdFiles.map((f) => path.resolve(f)))) if (exists(p)) md++;
  const g = readJSON(path.join(HOME, '.claude.json')) || {};
  mcp += Object.keys(g.mcpServers || {}).length;
  for (const d of dirs) {
    const proj = (g.projects || {})[d.replace(/\\/g, '/')] || {};
    mcp += Object.keys(proj.mcpServers || {}).length;
    mcp += Object.keys((readJSON(path.join(d, '.mcp.json')) || {}).mcpServers || {}).length;
  }
  const settingsFiles = [path.join(HOME, '.claude', 'settings.json'), ...dirs.flatMap((d) => [path.join(d, '.claude', 'settings.json'), path.join(d, '.claude', 'settings.local.json')])];
  const enabled = {};
  for (const f of [...new Set(settingsFiles.map((f) => path.resolve(f)))]) {
    const s = readJSON(f); if (!s) continue;
    Object.assign(enabled, s.enabledPlugins || {});
    hooks += countHooks(s.hooks);
  }
  const inst = (readJSON(path.join(HOME, '.claude', 'plugins', 'installed_plugins.json')) || {}).plugins || {};
  for (const [name, on] of Object.entries(enabled)) {
    if (!on || !inst[name]) continue;
    const entry = Array.isArray(inst[name]) ? inst[name][0] : inst[name];
    const dir = entry && typeof entry.installPath === 'string' ? entry.installPath : '';
    if (!dir) continue;
    const pm = readJSON(path.join(dir, '.mcp.json'));
    if (pm) mcp += Object.keys(pm.mcpServers || pm).length;
    hooks += countHooks((readJSON(path.join(dir, 'hooks', 'hooks.json')) || {}).hooks);
  }
  return { md, mcp, hooks };
}

// ---------- 渲染 ----------
let raw = '';
process.stdin.on('data', (c) => (raw += c));
process.stdin.on('end', () => {
  let inp = {};
  try { inp = JSON.parse(raw); } catch {}
  if (!inp || typeof inp !== 'object') inp = {};
  const str = (v) => (typeof v === 'string' && v ? v : '');
  const cwd = str(inp.cwd) || str(inp.workspace?.current_dir) || process.cwd();
  const projectDir = str(inp.workspace?.project_dir) || cwd;
  const st = parseTranscript(inp.transcript_path);
  const lines = [];

  // 推理强度跟模型放一起：两者共同决定这一轮的质量和消耗
  const effort = typeof inp.effort === 'string' ? inp.effort : inp.effort?.level;
  const shown = inp.model?.display_name || inp.model?.id || 'Claude';
  // 输入里的 model/effort 只是会话默认；上一轮实际由别的模型回答时，实际模型放前面，默认值退为注释，免得被当成实际用的模型
  // 同一个模型在两处的写法不一样（记录里带日期后缀，输入里可能只有显示名），抹平了再比
  const same = (a, b) => {
    const norm = (v) => String(v || '').replace(/\[1m\]$/i, '').replace(/-\d{8}$/, '').replace(/\s*\(1M\)$/i, '').trim().toLowerCase().replace(/^claude[\s-]+/, '');
    return norm(a) === norm(b) || norm(modelName(a)) === norm(b);
  };
  const actual = st.lastModel && !same(st.lastModel, inp.model?.id) && !same(st.lastModel, shown) ? st.lastModel : '';
  // short：窗口窄时只留"上轮实际是谁"，默认模型和强度先省掉
  const headOf = (short) => actual
    ? paint('bold', modelName(actual)) + paint('dim', short ? ' 上轮实际' : ` 上轮实际 · 默认 ${shown}${effort ? ' · ' + effort : ''}`)
    : paint('bold', shown) + (effort ? paint('dim', ' · ' + effort) : '');

  // Claude Code 在状态栏左右各留了边，再留一点余量
  const budget = Math.max(40, termCols(inp.session_id) - 6);
  const BAR = 5;
  const pctOf = (p) => (typeof p !== 'boolean' && p !== null && p !== '' && Number.isFinite(Number(p)) ? Math.max(0, Math.min(100, Math.round(Number(p)))) : 0);
  // withBar=false 时只给数字：窄窗口里先保住数字
  const meter = (p, withBar) => {
    p = pctOf(p);
    // 用量正常时不上色，颜色留给需要注意的时候；有用量但不足一格时也亮一格，避免"用了却全空"
    const n = p > 0 ? Math.max(1, Math.round((p / 100) * BAR)) : 0, c = p >= 80 ? 'red' : p >= 60 ? 'yellow' : null;
    return (withBar ? `${paint(c, '█'.repeat(n))}${paint('dim', '░'.repeat(BAR - n))} ` : '') + paint(c, p + '%');
  };
  // 重置时间一般是秒；也认毫秒和 ISO 字符串，认不出就不显示
  const reset = (ts, withDay) => {
    const n = Number(ts);
    const ms = typeof ts === 'string' && !Number.isFinite(n) ? Date.parse(ts) : n > 1e11 ? n : n * 1000;
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms), hm = d.toTimeString().slice(0, 5);
    return paint('dim', ` ${withDay ? `${d.getMonth() + 1}/${d.getDate()} ` : ''}${hm}重置`);
  };
  const cw = inp.context_window || {};
  const size = cw.context_window_size || (/1m|1M/.test(inp.model?.id || inp.model?.display_name || '') ? 1e6 : 2e5);
  const ctxPct = cw.used_percentage ?? (st.lastCtx ? (st.lastCtx / size) * 100 : 0);
  const rl = rateLimits(inp.rate_limits) || {}; // 仅订阅账号登录时有
  const fh = rl.five_hour || {};
  const showFh = Boolean(rl.five_hour) && (SHOW_5H || pctOf(fh.used_percentage) >= FIVE_HOUR_WARN);
  const repo = gitDir(String(projectDir));
  const branch = repo ? gitBranch(repo) : '';
  const project = path.basename(String(projectDir)) || String(projectDir);

  // 第 1 行：模型 │ 项目 · 分支 │ 上下文 │（5 小时，快用完才有）│ 本周
  // 窗口窄了按这个顺序省：重置时间 → 进度条和"默认模型"的说明 → 分支 → 项目名截短。模型、上下文和额度的数字始终保住
  lines.push(fit((lv) => {
    const l1 = [headOf(lv >= 2), clipW(project, lv >= 4 ? 12 : 28) + (branch && lv < 3 ? paint('dim', ' · ' + clipW(branch, 22)) : ''), `${paint('dim', '上下文')} ${meter(ctxPct, lv < 2)}`];
    if (showFh) l1.push(`${paint('dim', '5小时')} ${meter(fh.used_percentage, lv < 2)}${lv < 1 ? reset(fh.resets_at, false) : ''}`);
    if (rl.seven_day) l1.push(`${paint('dim', '本周')} ${meter(rl.seven_day.used_percentage, lv < 2)}${lv < 1 ? reset(rl.seven_day.resets_at, true) : ''}`);
    return l1.join(sep);
  }, 4, budget));

  // 第 2 行：标题 · 会话名 · 账号 │ 时长 │ 没推的提交 · 没提交的文件 │ 后台命令 │ 失败的工具 │ 配置数
  const who = [];
  if (TITLE) who.push(paint('orange', TITLE));
  // 会话名是 Claude Code 自动起的，每个会话都有；默认不占地方
  if (SHOW_SESSION && inp.session_name) who.push(paint('dim', clipW(inp.session_name, 28)));
  if (SHOW_ACCOUNT) {
    const oa = (readJSON(path.join(HOME, '.claude.json')) || {}).oauthAccount || {};
    const plan = { claude_max: 'Max', claude_pro: 'Pro', claude_team: 'Team', claude_enterprise: 'Enterprise' }[oa.organizationType] || '';
    // 邮箱打码：截图发内容时不暴露完整账号
    const email = (oa.emailAddress || '').replace(/^(.{4}).*(@.*)$/, '$1***$2');
    if (email || plan) who.push(paint('dim', [email, plan].filter(Boolean).join(' ')));
  }
  // 第 2 行回答的是"有没有东西没收尾"：没推的提交、没提交的文件、还在跑的后台命令、失败过的工具
  const dur = count(inp.cost?.total_duration_ms) >= 1000 ? fmtDur(count(inp.cost.total_duration_ms)) : ''; // 刚开的会话不显示"0s"
  const cfg = countConfig(cwd, projectDir);
  // 查仓库出任何岔子（没装 git、环境不让起进程）都只是少显示这一段
  let work = null;
  try { work = repo ? gitWork(repo) : null; } catch {}
  // tight：窗口窄时只留数字，"工作区干净"和增删行数先省掉；terse：再窄就用最短的说法。
  // 说"几处"不说"几个文件"：新建的整个文件夹 git 只算一处
  const workText = (tight, terse) => {
    if (!work) return '';
    const parts = [];
    if (work.ahead) parts.push(terse ? `${work.ahead} 没推` : `${work.ahead} 个提交没推`);
    else if (work.noUpstream && !terse) parts.push('分支没推过');
    if (work.dirty) parts.push((terse ? `${work.dirty} 没提交` : `${work.dirty} 处没提交`) + (!tight && (work.added || work.removed) ? paint('dim', ` +${work.added} -${work.removed}`) : ''));
    else if (!tight) parts.push(paint('dim', '工作区干净'));
    return parts.join(paint('dim', ' · '));
  };
  // 超过 3 小时还没等到结束通知的后台命令多半是会话重开时丢了的，不算
  const bgCount = Object.values(st.bg || {}).filter((b) => Date.now() - b.start < 3 * 3600e3).length;
  // 工具只在失败过的时候出现：调了多少次不帮人做决定，失败了才值得看一眼
  const failed = Object.entries(st.tools).filter(([, t]) => t.err).sort((a, b) => b[1].err - a[1].err);
  const failText = (max) => failed.slice(0, max).map(([n, t]) => paint('dim', n) + paint('red', ` ✗${t.err}`)).join(paint('dim', ' · '));
  const failSum = failed.reduce((n, [, t]) => n + t.err, 0);
  const cfgText = paint('dim', `${cfg.md} CLAUDE.md · ${cfg.mcp} MCPs · ${cfg.hooks} 钩子`);
  // 窗口窄了按这个顺序省：配置数 → 标题和会话名 → "工作区干净"和增删行数、失败的工具只留前 2 个
  // → 全用最短的说法、失败次数合成一个数 → 时长。没收尾的那几个数字始终在
  lines.push(fit((lv) => {
    const l2 = [];
    if (who.length && lv < 2) l2.push(who.join(paint('dim', ' · ')));
    if (dur && lv < 5) l2.push(paint('dim', dur));
    const w = workText(lv >= 3, lv >= 4);
    if (w) l2.push(w);
    if (bgCount) l2.push(`${paint('cyan', '●')} 后台 ${bgCount}` + (lv < 4 ? ' 个在跑' : ''));
    if (failed.length) l2.push(lv < 4 ? failText(lv < 3 ? 4 : 2) : paint('red', `✗${failSum}`));
    if (lv < 1) l2.push(cfgText);
    // 什么都没有（刚开的会话、窄窗口）时至少留配置数，不让这一行空着
    return (l2.length ? l2 : [cfgText]).join(sep);
  }, 5, budget));

  // 运行中的工具：长下载/安装在这里能看到已等多久
  const now = Date.now();
  for (const p of Object.values(st.pending).slice(-3)) {
    const el = now - p.start;
    const color = el > 120e3 ? 'red' : el > 30e3 ? 'yellow' : 'cyan';
    const desc = String(p.desc).replace(/\s+/g, ' ').slice(0, 60);
    lines.push(`${paint(color, '●')} ${p.name}${p.bg ? paint('dim', ' 后台') : ''} ${paint('dim', desc)} ${paint(color, fmtDur(el))}`);
  }

  // 子代理
  // 超过 3 小时还没结束的多半是没等到结束通知的僵尸项，不显示
  const agents = Object.values(st.agents).filter((a) => !a.done && now - a.start < 3 * 3600e3).slice(-4);
  for (const a of agents) {
    lines.push(`${paint('cyan', '●')} ${a.type}${a.model ? paint('dim', ` ${a.model}`) : ''} ${paint('dim', a.desc)} ${paint('dim', fmtDur(now - a.start))}`);
  }

  process.stdout.write(lines.join('\n'));
});
