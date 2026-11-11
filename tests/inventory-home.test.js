const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('环境清单仅从指定 HOME 的缓存读取，不触碰真实 HOME', () => {
  const home = path.resolve('synthetic-home');
  const expected = path.join(home, '.claude', 'env-inventory.md');
  let output = '';
  const fakeFS = {
    statSync(file) { assert.equal(file, expected); return { mtimeMs: Date.now() }; },
    readFileSync(file) { assert.equal(file, expected); return '合成缓存'; },
    writeFileSync(file) { assert.equal(file, expected); throw new Error('新鲜缓存不应重写'); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../files/env-inventory.js'), 'utf8'), {
    require(name) {
      if (name === 'fs') return fakeFS;
      if (name === 'path') return path;
      if (name === 'os') return { homedir: () => path.resolve('forbidden-home') };
      if (name === 'child_process') return { spawnSync() { throw new Error('新鲜缓存不应探测'); } };
      throw new Error(name);
    },
    process: { env: { CC_WORKBENCH_HOME: home }, argv: [], stdout: { write(s) { output += s; } } },
  });
  assert.equal(output, '合成缓存\n');
});
