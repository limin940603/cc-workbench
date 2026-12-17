// 自带招式的文件检查：字段齐、短话不撞车、提到别的招式时名字对得上、正文不让 AI 自己多动手
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'files', 'cc-copilot', 'playbooks');
const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.md') && !f.startsWith('_')).map((f) => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(fs.readFileSync(path.join(DIR, f), 'utf8'));
  assert.ok(m, `${f} 缺开头的字段`);
  const get = (k) => (new RegExp(`^${k}: *(.*)$`, 'm').exec(m[1]) || [])[1] || '';
  return { file: f, name: get('名称'), when: get('何时用'), says: get('常说').split(/[,，、]\s*/).filter(Boolean), body: m[2].trim() };
});

test('自带招式：名称和文件名一致，何时用和正文不为空', () => {
  assert.ok(all.length >= 40);
  for (const p of all) {
    assert.strictEqual(`${p.name}.md`.normalize('NFC'), p.file.normalize('NFC'));
    assert.ok(p.when && p.body, p.file);
  }
});

test('自带招式：同一句"常说"不能挂在两招上', () => {
  const owner = new Map();
  for (const p of all) for (const s of p.says) {
    assert.ok(!owner.has(s), `"${s}" 同时挂在「${owner.get(s)}」和「${p.name}」上`);
    owner.set(s, p.name);
  }
});

test('自带招式："何时用"里指到别的招式时，那一招要真的存在', () => {
  const names = new Set(all.map((p) => p.name));
  for (const p of all) for (const [, n] of p.when.matchAll(/用「(.+?)」/g)) assert.ok(names.has(n), `「${p.name}」指到不存在的「${n}」`);
});

test('复盘和视频打磨：没点名要改的只列出来，不直接动手', () => {
  const body = (n) => all.find((p) => p.name === n).body;
  assert.match(body('复盘改进'), /只列改法，不动文件/);
  assert.doesNotMatch(body('复盘改进'), /直接改好/);
  assert.match(body('视频打磨'), /只改我点名的地方/);
});
