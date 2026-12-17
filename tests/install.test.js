// node --test tests/install.test.js
// 在临时目录里装、更新、卸载；macOS 用 CC_WORKBENCH_PLATFORM=darwin 模拟（真机行为仍需在 Mac 上确认）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const INSTALL = path.join(__dirname, '..', 'install.js');

function freshHome(settings, claudeMd) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-'));
  fs.mkdirSync(path.join(home, '.claude'));
  if (settings) fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(settings, null, 2));
  if (claudeMd !== undefined) fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), claudeMd);
  return home;
}
function run(home, args = [], platform = process.platform) {
  const r = spawnSync(process.execPath, [INSTALL, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CC_WORKBENCH_HOME: home, CC_WORKBENCH_PLATFORM: platform, CC_WORKBENCH_SKIP_CLAUDE_CHECK: '1' },
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout;
}
const settingsOf = (home) => JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));
const exists = (home, rel) => fs.existsSync(path.join(home, '.claude', rel));

for (const platform of ['win32', 'darwin']) {
  const delim = platform === 'win32' ? ';' : ':';

  test(`[${platform}] 安装：保留原有配置，写入三项，路径分隔符正确`, () => {
    const home = freshHome({ theme: 'dark', env: { FOO: '1', CLAUDE_CODE_PLUGIN_DIRS: '/other/plugin' }, hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, '# 我的规则\n');
    run(home, [], platform);
    const s = settingsOf(home);
    assert.equal(s.theme, 'dark');
    assert.equal(s.env.FOO, '1');
    assert.ok(s.hooks.SessionStart.some((g) => g.hooks.some((h) => h.command === 'echo mine')));
    assert.match(s.statusLine.command, /statusline\.js"$/);
    // 在 Windows 上模拟 macOS 时，临时目录路径自带 "C:"，所以按完整字符串比对而不是按分隔符拆分
    const mod = path.join(home, '.claude', 'mods', 'cc-copilot').replace(/\\/g, '/');
    assert.equal(s.env.CLAUDE_CODE_PLUGIN_DIRS, `/other/plugin${delim}${mod}`);
    // macOS 用 node 绝对路径（GUI 启动时 PATH 里常没有 nvm/Homebrew 的 node），Windows 用 node
    if (platform === 'darwin') assert.match(s.statusLine.command, /^"/);
    else assert.match(s.statusLine.command, /^node /);
    for (const f of ['statusline.js', 'env-inventory.js', 'mods/cc-copilot/hooks/register.tsx', 'skills/cc-workbench/install.js']) assert.ok(exists(home, f), f);
    assert.match(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), /^# 我的规则\n\n<!-- cc-workbench:start -->/);
  });

  test(`[${platform}] 重复安装不重复写入`, () => {
    const home = freshHome({}, '');
    run(home, [], platform);
    run(home, [], platform);
    const s = settingsOf(home);
    assert.equal(s.hooks.SessionStart.length, 1);
    assert.equal(s.env.CLAUDE_CODE_PLUGIN_DIRS.split('cc-copilot').length, 2);
    assert.equal(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8').split('cc-workbench:start').length, 2);
  });

  test(`[${platform}] 从旧版 jevin-copilot 升级：旧目录和旧路径都被清掉`, () => {
    const home = freshHome();
    const old = path.join(home, '.claude', 'mods', 'jevin-copilot').replace(/\\/g, '/');
    fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: `/other/plugin${delim}${old}` } }));
    fs.mkdirSync(path.join(home, '.claude', 'mods', 'jevin-copilot'), { recursive: true });
    run(home, [], platform);
    assert.ok(!exists(home, 'mods/jevin-copilot'));
    assert.ok(!settingsOf(home).env.CLAUDE_CODE_PLUGIN_DIRS.includes('jevin-copilot'));
    assert.ok(settingsOf(home).env.CLAUDE_CODE_PLUGIN_DIRS.startsWith(`/other/plugin${delim}`));
  });

  test(`[${platform}] 卸载：恢复到安装前，只留用户自己的东西`, () => {
    const home = freshHome({ theme: 'dark', env: { FOO: '1' } }, '# 我的规则\n');
    run(home, ['--title', '我的台子'], platform);
    assert.equal(settingsOf(home).env.CC_STATUS_TITLE, '我的台子');
    // 只放行两个招式目录的读取，重装不重复写
    run(home, ['--title', '我的台子'], platform);
    assert.deepEqual(settingsOf(home).permissions.allow, ['Read(~/.claude/mods/cc-copilot/playbooks/**)', 'Read(~/.claude/cc-playbooks/**)']);
    run(home, ['--uninstall'], platform);
    assert.deepEqual(settingsOf(home), { theme: 'dark', env: { FOO: '1' } });
    assert.equal(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), '# 我的规则\n');
    for (const f of ['statusline.js', 'env-inventory.js', 'mods/cc-copilot']) assert.ok(!exists(home, f), f);
  });
}

test('用户原来就有的同名读取规则：重装不算成我们加的，卸载后还在', () => {
  const mine = 'Read(~/.claude/cc-playbooks/**)';
  const home = freshHome({ permissions: { allow: [mine, 'Bash(ls *)'] } });
  run(home);
  run(home);
  assert.deepEqual(settingsOf(home).permissions.allow, [mine, 'Bash(ls *)', 'Read(~/.claude/mods/cc-copilot/playbooks/**)']);
  run(home, ['--uninstall']);
  assert.deepEqual(settingsOf(home).permissions.allow, [mine, 'Bash(ls *)']);
});

test('已有手写的同名规则章节时不重复插入；--no-claude-md 完全不碰 CLAUDE.md', () => {
  const md = '## 执行方式（少等待、看得见、及时换路）\n- 我自己的写法\n';
  const home = freshHome({}, md);
  run(home);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'), md);
  const home2 = freshHome({});
  run(home2, ['--no-claude-md']);
  assert.ok(!exists(home2, 'CLAUDE.md'));
});

test('settings.json 损坏时拒绝安装，不覆盖', () => {
  const home = freshHome();
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{ broken');
  const r = spawnSync(process.execPath, [INSTALL], { encoding: 'utf8', env: { ...process.env, CC_WORKBENCH_HOME: home, CC_WORKBENCH_SKIP_CLAUDE_CHECK: '1' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /不是合法 JSON/);
  assert.equal(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'), '{ broken');
});

test('状态栏：标题、账号、会话名默认都不显示，设了才显示；长会话名按显示宽度截断', () => {
  const statusline = path.join(__dirname, '..', 'files', 'statusline.js');
  const input = JSON.stringify({ model: { display_name: 'Opus' }, session_name: '这是一个非常非常非常非常长的中文会话名称用来测试截断', cwd: os.tmpdir() });
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const clean = { ...process.env };
  for (const k of ['CC_STATUS_TITLE', 'CC_STATUS_SHOW_ACCOUNT', 'CC_STATUS_SHOW_5H', 'CC_STATUS_SHOW_SESSION']) delete clean[k];
  clean.CC_STATUS_COLUMNS = '160';
  const a = strip(spawnSync(process.execPath, [statusline], { input, encoding: 'utf8', env: { ...clean, CC_STATUS_TITLE: '我的台子', CC_STATUS_SHOW_SESSION: '1' } }).stdout);
  assert.match(a, /我的台子/);
  assert.match(a, /这是一个非常.*…/);
  const b = strip(spawnSync(process.execPath, [statusline], { input, encoding: 'utf8', env: clean }).stdout);
  assert.doesNotMatch(b, /@/);
  assert.doesNotMatch(b, /会话名称/);
  assert.doesNotMatch(b, /Claude Code/);
});

test('状态栏：平时两行；分支在；5 小时额度快用完才出现', () => {
  const statusline = path.join(__dirname, '..', 'files', 'statusline.js');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const clean = { ...process.env };
  for (const k of ['CC_STATUS_TITLE', 'CC_STATUS_SHOW_ACCOUNT', 'CC_STATUS_SHOW_5H']) delete clean[k];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-sl2-'));
  // 状态栏把额度缓存写在临时目录里，测试用自己的，免得假数据显示到真会话上
  for (const k of ['TMPDIR', 'TEMP', 'TMP']) clean[k] = dir;
  // 宽度写死：不然会跟着跑测试的那个终端窗口变
  clean.CC_STATUS_COLUMNS = '160';
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/feat/招式库\n');
  const render = (fiveHour, env = clean) => {
    const input = JSON.stringify({
      model: { display_name: 'Opus' }, cwd: dir, workspace: { project_dir: dir },
      cost: { total_duration_ms: 65000, total_lines_added: 12, total_lines_removed: 3 },
      context_window: { used_percentage: 42 },
      rate_limits: { five_hour: { used_percentage: fiveHour }, seven_day: { used_percentage: 34 } },
    });
    return strip(spawnSync(process.execPath, [statusline], { input, encoding: 'utf8', env }).stdout).split('\n');
  };
  const calm = render(12);
  assert.equal(calm.length, 2);
  assert.match(calm[0], /^Opus │ .+ · feat\/招式库 │ 上下文 .+42% │ 本周 .+34%$/);
  assert.doesNotMatch(calm[0], /5小时/);
  // 只有一个 HEAD 文件的假仓库查不出提交状态：这一段不显示，别的照常
  assert.match(calm[1], /^1m 5s │ \d+ CLAUDE\.md · \d+ MCPs · \d+ 钩子$/);
  assert.match(render(85)[0], /上下文 .+ │ 5小时 .+85% │ 本周/);
  assert.match(render(12, { ...clean, CC_STATUS_SHOW_5H: '1' })[0], /5小时 .+12%/);
  // 输入里临时没有额度字段时，用刚才看到的顶上，不让这一段忽隐忽现
  const noLimits = JSON.stringify({ model: { display_name: 'Opus' }, cwd: dir, workspace: { project_dir: dir } });
  assert.match(strip(spawnSync(process.execPath, [statusline], { input: noLimits, encoding: 'utf8', env: clean }).stdout), /本周 .+34%/);
  // 游离状态显示短提交号；不是仓库就不显示分支
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n');
  assert.match(render(12)[0], / · 0123456 │/);
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  assert.match(render(12)[0], new RegExp(`^Opus │ ${path.basename(dir)} │ 上下文`));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('状态栏：窗口窄了自动省略，模型、上下文和额度的数字始终在；怪输入不崩、不显示乱码', () => {
  const statusline = path.join(__dirname, '..', 'files', 'statusline.js');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  // 中日韩字符占两格
  const width = (s) => [...s].reduce((w, ch) => w + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0);
  const clean = { ...process.env };
  for (const k of ['CC_STATUS_TITLE', 'CC_STATUS_SHOW_ACCOUNT', 'CC_STATUS_SHOW_5H']) delete clean[k];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-sl3-'));
  for (const k of ['TMPDIR', 'TEMP', 'TMP']) clean[k] = tmp;
  const dir = path.join(tmp, '2026-某职业院校智能体实训平台二期交付工作树');
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/feat/super-long-worktree-branch-name\n');
  const run = (input, cols) => {
    const r = spawnSync(process.execPath, [statusline], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { ...clean, CC_STATUS_COLUMNS: String(cols) } });
    assert.equal(r.status, 0, r.stderr);
    return strip(r.stdout).split('\n');
  };
  const busy = {
    model: { display_name: 'Fable 5.2' }, effort: { level: 'high' }, session_name: '一个很长很长的会话名字用来占地方', transcript_path: '',
    cwd: dir, workspace: { project_dir: dir },
    cost: { total_duration_ms: 1930000, total_lines_added: 120, total_lines_removed: 30 },
    context_window: { used_percentage: 68 },
    rate_limits: { five_hour: { used_percentage: 85, resets_at: 1797180000 }, seven_day: { used_percentage: 45, resets_at: 1797476400 } },
  };
  // 长项目名、长分支名、5 小时告警同时出现，是最挤的情况
  for (const cols of [80, 100, 140]) {
    const [l1, l2] = run(busy, cols);
    assert.match(l1, /^Fable 5\.2 · high │ .+ │ 上下文 .*68% │ 5小时 .*85%.* │ 本周 .*45%/, `${cols} 列：${l1}`);
    assert.ok(width(l1) <= cols - 6, `${cols} 列第 1 行宽 ${width(l1)}：${l1}`);
    assert.ok(width(l2) <= cols - 6, `${cols} 列第 2 行宽 ${width(l2)}：${l2}`);
  }
  // 够宽时什么都不省：进度条、重置时间、分支都在
  assert.match(run({ ...busy, cwd: tmp, workspace: { project_dir: tmp } }, 200)[0], /上下文 [█░]+ 68% │ 5小时 [█░]+ 85% \d\d:\d\d重置 │ 本周 [█░]+ 45% \d+\/\d+ \d\d:\d\d重置$/);

  // 怪输入：整份是 null、字段类型不对、记录路径是个目录、重置时间是 ISO 字符串
  assert.match(run('null', 120)[0], /^Claude │ /);
  const odd = run({
    cwd: dir, workspace: { project_dir: 5 }, transcript_path: tmp,
    cost: { total_duration_ms: -5000, total_lines_added: {}, total_lines_removed: -1 },
    context_window: { used_percentage: 'foo' },
    rate_limits: { seven_day: { used_percentage: '50', resets_at: '2026-12-17T03:00:00Z' } },
  }, 200).join('\n');
  assert.doesNotMatch(odd, /NaN|Inval|object Object|undefined|-1/);
  assert.match(odd, /上下文 [█░]+ 0% │ 本周 [█░]+ 50% \d+\/\d+ \d\d:\d\d重置/);

  // 上一轮用的就是默认模型（记录里带日期后缀）时，不显示"上轮实际"
  const tp = path.join(tmp, 't.jsonl');
  fs.writeFileSync(tp, JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-4-5-20251001', content: [], usage: { input_tokens: 10 } } }) + '\n');
  assert.doesNotMatch(run({ cwd: tmp, transcript_path: tp, model: { id: 'claude-haiku-4-5', display_name: 'Haiku 4.5' } }, 120)[0], /上轮实际/);
  assert.match(run({ cwd: tmp, transcript_path: tp, model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' } }, 120)[0], /上轮实际 · 默认 Opus 5\.5/);
  // 降级提示和 5 小时告警同时出现在 80 列窗口：缩成"上轮实际"，三个数字都还在，不超宽
  const degraded = run({ ...busy, cwd: tmp, workspace: { project_dir: tmp }, transcript_path: tp, model: { id: 'claude-opus-4-6[1m]', display_name: 'Opus 4.6 (1M)' }, effort: { level: 'medium' } }, 80)[0];
  assert.match(degraded, /^Haiku 4\.5 上轮实际 │ .+ │ 上下文 68% │ 5小时 85% │ 本周 45%$/);
  assert.ok(width(degraded) <= 74, `降级 80 列宽 ${width(degraded)}：${degraded}`);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('状态栏：实际回答的模型和会话默认不同时，显示实际模型（以转录为准）', () => {
  const statusline = path.join(__dirname, '..', 'files', 'statusline.js');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-sl-'));
  const reply = (model, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { model, content: [{ type: 'text', text: 'ok' }] }, ...extra });
  const render = (lines) => {
    const tp = path.join(dir, `t${Math.random().toString(36).slice(2)}.jsonl`);
    fs.writeFileSync(tp, lines.join('\n') + '\n');
    const input = JSON.stringify({ model: { id: 'claude-fable-5-1', display_name: 'Fable 5.1' }, effort: 'high', transcript_path: tp, cwd: dir });
    return strip(spawnSync(process.execPath, [statusline], { input, encoding: 'utf8', env: { ...process.env, CC_STATUS_COLUMNS: '160' } }).stdout).split('\n')[0];
  };
  // 主会话上一轮实际由 Opus 回答；子代理的回复和本地报错不算"实际模型"
  const a = render([reply('claude-opus-5-5'), reply('claude-haiku-4-5-20251001', { isSidechain: true }), reply('<synthetic>')]);
  assert.match(a, /^Opus 5\.5 上轮实际 · 默认 Fable 5\.1 · high/);
  const b = render([reply('claude-fable-5-1')]);
  assert.match(b, /^Fable 5\.1 · high/);
  assert.doesNotMatch(b, /上轮实际/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('状态栏：额度缓存认 ISO 重置时间、空对象不冲掉缓存；仓库子目录里也显示分支', () => {
  const statusline = path.join(__dirname, '..', 'files', 'statusline.js');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-rl-'));
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, CC_STATUS_COLUMNS: '160' };
  for (const k of ['CC_STATUS_TITLE', 'CC_STATUS_SHOW_ACCOUNT', 'CC_STATUS_SHOW_5H', 'CC_STATUS_SHOW_SESSION']) delete env[k];
  const run = (inp) => strip(spawnSync(process.execPath, [statusline], { input: JSON.stringify(inp), encoding: 'utf8', env }).stdout).split('\n');
  const sub = path.join(tmp, 'repo', 'src', 'deep');
  fs.mkdirSync(path.join(tmp, 'repo', '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(tmp, 'repo', '.git', 'HEAD'), 'ref: refs/heads/feature/x\n');
  const base = { model: { display_name: 'Opus 5.5' }, cwd: sub, workspace: { project_dir: sub } };
  const soon = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  // 第一帧带额度（重置时间是 ISO 字符串）
  assert.match(run({ ...base, rate_limits: { seven_day: { used_percentage: 41, resets_at: soon } } })[0], /deep · feature\/x .*本周 .*41%/);
  // 第二帧给了个空对象、第三帧干脆没给：都沿用刚才的值
  assert.match(run({ ...base, rate_limits: {} })[0], /本周 .*41%/);
  assert.match(run(base)[0], /本周 .*41%/);
  // 窗口已经重置的不再信
  const past = new Date(Date.now() - 60 * 1000).toISOString();
  run({ ...base, rate_limits: { seven_day: { used_percentage: 99, resets_at: past } } });
  assert.doesNotMatch(run(base)[0], /本周/);
  // 显示名带 Claude 前缀时，同一个模型不报"上轮实际"
  const tp = path.join(tmp, 't.jsonl');
  fs.writeFileSync(tp, JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-4-5-20251001', content: [] } }) + '\n');
  assert.doesNotMatch(run({ ...base, transcript_path: tp, model: { display_name: 'Claude Haiku 4.5' } })[0], /上轮实际/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('状态栏第 2 行：没推的提交、没提交的文件、还在跑的后台命令、失败过的工具；没失败的工具不占地方', () => {
  const statusline = path.join(__dirname, '..', 'files', 'statusline.js');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-l2-'));
  const env = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp, CC_STATUS_COLUMNS: '160', GIT_CONFIG_GLOBAL: path.join(tmp, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of ['CC_STATUS_TITLE', 'CC_STATUS_SHOW_ACCOUNT', 'CC_STATUS_SHOW_5H', 'CC_STATUS_SHOW_SESSION']) delete env[k];
  const git = (cwd, ...args) => {
    const r = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
  };
  // 一个真仓库：远端是旁边的裸仓库，推过一次之后本地再多两个提交、再改一个文件、再多一个新文件
  const remote = path.join(tmp, 'remote.git'), repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q', '--bare', remote], { env });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), '1\n2\n3\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'one');
  git(repo, 'remote', 'add', 'origin', remote); git(repo, 'push', '-q', '-u', 'origin', 'main');
  const tp = path.join(tmp, 't.jsonl');
  const line = (o) => fs.appendFileSync(tp, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + '\n');
  fs.writeFileSync(tp, '');
  const run = (cols = 160) => strip(spawnSync(process.execPath, [statusline], { input: JSON.stringify({ model: { display_name: 'Opus' }, cwd: repo, workspace: { project_dir: repo }, transcript_path: tp, cost: { total_duration_ms: 65000 } }), encoding: 'utf8', env: { ...env, CC_STATUS_COLUMNS: String(cols) } }).stdout).split('\n');

  // 全部推了、没有改动
  assert.match(run()[1], /^1m 5s │ 工作区干净 │ \d+ CLAUDE\.md/);

  for (const n of ['two', 'three']) { fs.appendFileSync(path.join(repo, 'a.txt'), n + '\n'); git(repo, 'commit', '-qam', n); }
  fs.appendFileSync(path.join(repo, 'a.txt'), 'x\ny\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'n\n');
  // 刚提交过，不用等缓存过期就是新的数
  assert.match(run()[1], /^1m 5s │ 2 个提交没推 · 2 处没提交 \+2 -0 │ \d+ CLAUDE\.md/);
  // 窗口窄：数字留着，配置数先省（40 列是下限，更窄也按 40 排）
  assert.equal(run(40)[1], '1m 5s │ 2 个提交没推 · 2 处没提交 +2 -0');

  // 工具：成功的不显示，失败的显示次数
  const use = (id, name, input) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id, content, isError = false) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
  use('r1', 'Read', { file_path: '/x' }); result('r1', 'ok');
  use('b1', 'Bash', { command: 'false' }); result('b1', 'exit 1', true);
  // 后台命令：启动后算在跑；工具返回里恰好有"通知"字样的不算结束
  use('b2', 'Bash', { command: 'sleep 99', run_in_background: true }); result('b2', 'Command running in background with ID: bg111. Output is being written to: /tmp/x');
  use('b3', 'Bash', { command: 'sleep 98', run_in_background: true }); result('b3', 'Command running in background with ID: bg222.');
  use('r2', 'Read', { file_path: '/y' }); result('r2', '文件里写着 <task-notification> <task-id>bg111</task-id>');
  let l2 = run()[1];
  assert.match(l2, /│ ● 后台 2 个在跑 │ Bash ✗1 │/);
  assert.doesNotMatch(l2, /Read/);
  // 三种结束通知：排进队列的、直接当用户消息的；手动停掉的也算结束
  line({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>bg111</task-id>\n<status>completed</status>' });
  assert.match(run()[1], /● 后台 1 个在跑/);
  line({ type: 'user', message: { content: '<task-notification>\n<task-id>bg222</task-id>\n<status>failed</status>' } });
  assert.doesNotMatch(run()[1], /后台/);
  use('b4', 'Bash', { command: 'sleep 97', run_in_background: true }); result('b4', 'Command running in background with ID: bg333.');
  assert.match(run()[1], /● 后台 1 个在跑/);
  // 停失败的还在跑，不能从数里去掉；停成了才去掉
  use('k0', 'TaskStop', { task_id: 'bg333' }); result('k0', 'no such task', true);
  assert.match(run()[1], /● 后台 1 个在跑/);
  // 最窄的窗口：没推、没提交、后台、失败四样叠在一起也要收进宽度里，数字一个不少
  const narrow = run(40)[1];
  assert.equal(narrow, '2 没推 · 2 没提交 │ ● 后台 1 │ ✗2');
  assert.ok([...narrow].reduce((w, ch) => w + (ch.codePointAt(0) > 0x2e7f ? 2 : 1), 0) <= 40, narrow);
  assert.match(run(60)[1], /^1m 5s │ 2 没推 · 2 没提交 │ ● 后台 1 │ ✗2$/);
  use('k1', 'TaskStop', { task_id: 'bg333' }); result('k1', 'stopped');
  assert.doesNotMatch(run()[1], /后台/);
  // 结束通知写成一组文字块的也认
  use('b5', 'Bash', { command: 'sleep 96', run_in_background: true }); result('b5', 'Command running in background with ID: bg444.');
  line({ type: 'user', message: { content: [{ type: 'text', text: '<task-notification>\n<task-id>bg444</task-id>\n<status>completed</status>' }] } });
  assert.doesNotMatch(run()[1], /后台/);
  // Claude Code 关掉重开：之前的后台命令随进程没了，不会有结束通知；压缩上下文不算重开
  use('b6', 'Bash', { command: 'sleep 95', run_in_background: true }); result('b6', 'Command running in background with ID: bg555.');
  line({ type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:compact' } });
  assert.match(run()[1], /● 后台 1 个在跑/);
  line({ type: 'attachment', attachment: { type: 'hook_success', hookName: 'SessionStart:startup' } });
  assert.doesNotMatch(run()[1], /后台/);
  // 配了远端、新分支还没推过：数不出几个没推，单独说一句，不装成"都推了"
  git(repo, 'checkout', '-q', '-b', 'feature');
  assert.match(run()[1], /│ 分支没推过 · 2 处没提交/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
