const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
function script(file, modules, proc) {
  const output = { text: '', error: '', exit: null };
  const context = {
    require(name) { if (name in modules) return modules[name]; throw new Error(`未替换依赖 ${name}`); },
    __dirname: path.dirname(path.join(root, file)), Buffer, console: {
      log(s) { output.text += s + '\n'; }, error(s) { output.error += s + '\n'; },
    },
    process: { env: {}, argv: ['node', file], cwd: () => root, versions: { node: '24.0.0' },
      execPath: process.execPath, stdout: { write(s) { output.text += s; } },
      exit(code) { output.exit = code; }, ...proc },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  return output;
}

function inventory({ cached = false, failWrite = false } = {}) {
  let writes = 0;
  const result = script('files/env-inventory.js', {
    fs: { statSync() { if (!cached) throw new Error('missing'); return { mtimeMs: Date.now() }; },
      readFileSync: () => '缓存', readdirSync: () => ['sample-tool'],
      writeFileSync() { if (failWrite) throw new Error('只读目录'); writes++; } },
    os: { homedir: () => 'synthetic', platform: () => 'synthetic', arch: () => 'x64' }, path,
    child_process: { spawnSync(cmd) { return cmd.startsWith('node ') ? { status: 0, stdout: 'v24.0.0' } : { status: 1, stdout: '', stderr: '' }; } },
  });
  return { result, writes };
}
test('环境清单主路径：缺缓存时汇总假工具版本并保存', () => {
  const { result, writes } = inventory();
  assert.match(result.text, /node: v24.0.0/);
  assert.match(result.text, /未安装: npm/);
  assert.equal(writes, 1);
});
test('环境清单主路径：新缓存复用且不写', () => {
  const { result, writes } = inventory({ cached: true });
  assert.equal(result.text, '缓存\n'); assert.equal(writes, 0);
});
test('环境清单失败路径：缓存写失败明确暴露', () => {
  assert.throws(() => inventory({ failWrite: true }), /只读目录/);
});

function render(input) {
  const listeners = {};
  const result = script('files/statusline.js', {
    fs: { existsSync: () => false, readFileSync() { throw new Error('missing'); } },
    os: { homedir: () => 'synthetic', tmpdir: () => 'synthetic-tmp' }, path,
  }, { stdin: { on(name, fn) { listeners[name] = fn; } }, env: { CC_STATUS_TITLE: '合成工作台' } });
  listeners.data(input); listeners.end();
  return result.text.replace(/\x1b\[[0-9;]*m/g, '');
}
test('状态栏主路径：假输入渲染模型和额度', () => {
  const text = render(JSON.stringify({ model: { display_name: '合成模型' }, rate_limits: { five_hour: { used_percentage: 92 }, seven_day: { used_percentage: 42 } } }));
  assert.match(text, /合成模型/); assert.match(text, /5小时.*92%/); assert.match(text, /本周.*42%/); assert.match(text, /合成工作台/);
});
test('状态栏失败路径：损坏输入安全显示默认状态', () => {
  const text = render('{broken'); assert.match(text, /Claude/); assert.match(text, /上下文.*0%/);
});

function install(home, args = []) {
  return script('install.js', { fs, os: { homedir() { throw new Error('禁止真实HOME'); } }, path,
    child_process: { spawnSync(_cmd, childArgs) { return { status: 0, stdout: childArgs?.[0]?.endsWith('statusline.js') ? '上下文' : '合成环境清单', stderr: '' }; } },
  }, { env: { CC_WORKBENCH_HOME: home, CC_WORKBENCH_SKIP_CLAUDE_CHECK: '1' }, argv: ['node', 'install.js', ...args] });
}
function homeFor(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccwb-core-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
test('安装器主路径：假自检安装、重装、卸载保留用户配置', t => {
  const home = homeFor(t);
  fs.mkdirSync(path.join(home, '.claude'));
  const settings = path.join(home, '.claude/settings.json');
  fs.writeFileSync(settings, JSON.stringify({ theme: 'dark' }));
  assert.equal(install(home).exit, null); assert.equal(install(home).exit, null);
  assert.equal(JSON.parse(fs.readFileSync(settings)).hooks.SessionStart.length, 1);
  assert.equal(install(home, ['--uninstall']).exit, null);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)), { theme: 'dark' });
});
test('安装器失败路径：坏配置拒绝覆盖', t => {
  const home = homeFor(t);
  fs.mkdirSync(path.join(home, '.claude'));
  const settings = path.join(home, '.claude/settings.json');
  fs.writeFileSync(settings, '{broken');
  const result = install(home);
  assert.equal(result.exit, 1); assert.match(result.error, /不是合法 JSON/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{broken');
});
test('安装器失败路径：未知参数在创建目录前拒绝', t => {
  const home = homeFor(t);
  const result = install(home, ['--unknown']);
  assert.equal(result.exit, 1); assert.match(result.error, /不认识的参数/);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);
});
