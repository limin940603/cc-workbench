import { expect, mock, test } from 'claude-code/testing'

const BAND = { component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120 } } as const
const PANE = {
  plugin: 'cc-copilot',
  component: 'Pane',
  requestId: 'playbooks',
  props: { title: '招式库', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

const card = (name: string, when: string, body: string, alias = '') => `---\n名称: ${name}\n何时用: ${when}\n${alias ? `别名: ${alias}\n` : ''}---\n${body}\n`
const BUILTIN: Record<string, string> = {
  '根因排查.md': card('根因排查', '修 bug、报错', '先说根本原因：【现象】。只修根本原因，修完跑测试。', 'bug, 修bug'),
  '第一性原理.md': card('第一性原理', '修了又坏', '从第一性原理出发处理：【问题】。', '第一性'),
  '对抗式审查.md': card('对抗式审查', '功能做完准备上线', '对【改动】做对抗式审查。'),
}
const OWN: Record<string, string> = {
  '双层解释.md': card('双层解释', '概念听不懂', '我想学习的是：【概念】。分小白版和专业版解释。'),
  // 整段用的长招式：正文超过 1500 字
  '人生设计.md': card('人生设计', '规划未来', `# Role：人生设计师\n${'很长的角色设定。'.repeat(200)}`),
  // 缺"何时用"，不算招式，要在面板里报出来
  '随手记.md': '---\n名称: 随手记\n---\n没写何时用',
  '_说明.md': '这是说明文件，不是招式',
}

// 假的招式库：自带的在插件目录 playbooks/，自己攒的在主目录 .claude/cc-playbooks/
function library(on: any, own: Record<string, string> = OWN) {
  const dirOf = (p: string) => (/cc-playbooks/.test(p) ? own : /playbooks/.test(p) ? BUILTIN : null)
  on('env.get', (_$: unknown, e: any) => ({ value: e.name === 'HOME' ? '/home/u' : undefined }))
  on('fs.list', (_$: unknown, e: any) => {
    const dir = dirOf(String(e.path))
    return dir ? { value: Object.keys(dir).map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) } : { deny: 'ENOENT' }
  })
  on('fs.read', (_$: unknown, e: any) => {
    const path = String(e.path)
    const text = dirOf(path)?.[path.split('/').pop() ?? '']
    return text === undefined ? { deny: 'ENOENT' } : { value: text }
  })
}

function composer(on: any, initial: string) {
  const box = { draft: initial, fills: [] as string[] }
  on('prompt.read', () => ({ value: { text: box.draft, cursor: box.draft.length } }))
  on('prompt.fill', (_$: unknown, e: any) => {
    box.fills.push(e.text)
    box.draft = e.text
    return { isFilled: true }
  })
  return box
}

test('增强自动挑招式：清单交给模型，第一行的招式标记不进输入框，栏里说明用了哪一招', async ($, on) => {
  const asked: { system?: string; prompt: string }[] = []
  mock.store(on)
  library(on)
  const box = composer(on, '飞书推送昨晚又漏了一条大新闻，帮我修一下，上次修过一回了')
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ system: e.system, prompt: e.prompt })
    return { value: { isAnswered: true, text: '招式：根因排查、第一性原理、不存在的招式\n\n排查飞书推送漏发：先说根本原因……', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.redraw()
  await ui.press({ key: 'enhance' })
  const prompt = asked[0]?.prompt ?? ''
  expect(asked[0]?.system).toContain('最多 2 条')
  expect(asked[0]?.system).toContain('第一行写"招式：名称"')
  // 自己攒的排在自带的前面；整段用的长招式、格式不对的文件不进清单
  expect(prompt).toContain('招式库：\n### 双层解释')
  expect(prompt.indexOf('### 双层解释')).toBeLessThan(prompt.indexOf('### 根因排查'))
  expect(prompt).not.toContain('人生设计')
  expect(prompt).not.toContain('随手记')
  expect(prompt.endsWith('草稿：\n飞书推送昨晚又漏了一条大新闻，帮我修一下，上次修过一回了')).toBe(true)
  expect(box.fills).toEqual(['排查飞书推送漏发：先说根本原因……'])
  await ui.redraw()
  // 模型编出来的招式名不算
  expect(await ui.find({ type: 'Text', text: /已增强（用了招式：根因排查、第一性原理，/ })).toBeDefined()
  await ui.press({ key: 'undo' })
  expect(box.fills[1]).toBe('飞书推送昨晚又漏了一条大新闻，帮我修一下，上次修过一回了')
  await ui.unmount()
})

test('模型判断不用招式、或没按格式回答时，照常增强', async ($, on) => {
  const replies = ['招式：无\n\n把标题改成红色', '把标题改成红色']
  mock.store(on)
  library(on)
  const box = composer(on, '标题改红')
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: replies.shift(), usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  for (let i = 0; i < 2; i++) {
    box.draft = '标题改红'
    await ui.redraw()
    await ui.press({ key: 'enhance' })
    expect(box.fills.at(-1)).toBe('把标题改成红色')
    await ui.redraw()
    expect(await ui.find({ type: 'Text', text: /已增强（草稿短，按精简处理，/ })).toBeDefined()
  }
  await ui.unmount()
})

test('设置里把招式关掉后，增强不带招式库', async ($, on) => {
  const asked: { system?: string; prompt: string }[] = []
  mock.store(on)
  library(on)
  composer(on, '标题改红')
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ system: e.system, prompt: e.prompt })
    return { value: { isAnswered: true, text: '把标题改成红色', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.press({ key: 'more' })
  await ui.redraw()
  await ui.press({ key: 'playbook' }) // 自动 → 关
  await ui.redraw()
  await ui.press({ key: 'enhance' })
  expect(asked[0]?.prompt).toBe('草稿：\n标题改红')
  expect(asked[0]?.system).not.toContain('招式')
  await ui.unmount()
})

test('招式库读取出错时增强照常完成，并说明这次没用招式', async ($, on) => {
  mock.store(on)
  // 不给 env.get 和 fs.list 垫实现：相当于引擎拒绝了这两个调用
  const box = composer(on, '把这段话改得更清楚一点，面向第一次接触的读者来写')
  on('session.messages', () => ({ value: [] }) as any)
  on('fs.read', () => ({ deny: 'ENOENT' }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: '改写这段话', usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.redraw()
  await ui.press({ key: 'enhance' })
  expect(box.fills).toEqual(['改写这段话'])
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /招式库没读到（.*env\.get.*），这次没用招式/ })).toBeDefined()
  await ui.unmount()
})

test('++招式名 点名用一招：名字不用打全；对不上任何招式就照常发送', async ($, on) => {
  const asked: { system?: string; prompt: string }[] = []
  mock.store(on)
  library(on)
  const box = composer(on, '')
  on('session.messages', () => ({ value: [] }) as any)
  on('command.register', (_$, e) => ({ value: { command: (e as any).name } }) as any)
  on('session.start', (_$, e) => ({ cwd: (e as any).cwd }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ system: e.system, prompt: e.prompt })
    return { value: { isAnswered: true, text: '招式：第一性原理\n\n从第一性原理出发处理推送漏发', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)
  await $.session.start({ source: 'startup', cwd: '/tmp' } as any)

  const named = await $.prompt.submit({ text: '推送又漏了 ++第一性', origin: { kind: 'composer' } } as any)
  expect((named as any).drop).toContain('招式「第一性原理」')
  await new Promise(r => setTimeout(r, 0))
  expect(asked[0]?.system).toContain('用户点名要用招式「第一性原理」')
  // 点名时只带这一招，草稿里不留 ++ 标记
  expect(asked[0]?.prompt).toContain('### 第一性原理')
  expect(asked[0]?.prompt).not.toContain('### 根因排查')
  expect(asked[0]?.prompt.endsWith('草稿：\n推送又漏了')).toBe(true)
  expect(box.fills).toEqual(['从第一性原理出发处理推送漏发'])

  const plain = await $.prompt.submit({ text: '我想学 c++ 入门', origin: { kind: 'composer' } } as any)
  expect((plain as any).drop).toBeUndefined()
  expect((plain as any).text).toBe('我想学 c++ 入门')
  expect(asked.length).toBe(1)
})

test('招式库面板：自己攒的在前，格式不对的文件点名提示；空输入框点一招是把正文放进去', async ($, on) => {
  mock.store(on)
  library(on)
  const box = composer(on, '')
  let closed = 0
  on('command.register', (_$, e) => ({ value: { command: (e as any).name } }) as any)
  on('session.start', (_$, e) => ({ cwd: (e as any).cwd }) as any)
  on('ui.close', () => {
    closed += 1
    return { value: undefined } as any
  })
  await $.session.start({ source: 'startup', cwd: '/tmp' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  expect(await ui.find({ type: 'Text', text: /没读进来.*随手记\.md/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /_说明/ })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'pick-人生设计' })).toBeDefined()
  await ui.press({ key: 'pick-根因排查' })
  expect(closed).toBe(1)
  expect(box.fills).toEqual(['先说根本原因：【现象】。只修根本原因，修完跑测试。'])
  await ui.unmount()

  const band = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  expect(await band.find({ type: 'Text', text: /已放入招式「根因排查」，把【】换成你的情况后回车/ })).toBeDefined()
  await band.unmount()
})

test('招式库面板：有草稿时点一招是按它改写；整段用的长招式不过模型，草稿附在后面', async ($, on) => {
  const asked: { system?: string; prompt: string }[] = []
  mock.store(on)
  library(on)
  const box = composer(on, '登录页点了没反应')
  on('command.register', (_$, e) => ({ value: { command: (e as any).name } }) as any)
  on('session.start', (_$, e) => ({ cwd: (e as any).cwd }) as any)
  on('session.messages', () => ({ value: [] }) as any)
  on('ui.close', () => ({ value: undefined }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ system: e.system, prompt: e.prompt })
    return { value: { isAnswered: true, text: '招式：根因排查\n\n排查登录页点击无反应', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  await $.session.start({ source: 'startup', cwd: '/tmp' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await ui.press({ key: 'pick-根因排查' })
  expect(asked[0]?.system).toContain('用户点名要用招式「根因排查」')
  expect(box.fills).toEqual(['排查登录页点击无反应'])

  box.draft = '我 35 岁，想换行业'
  await ui.press({ key: 'pick-人生设计' })
  expect(asked.length).toBe(1)
  expect(box.fills[1]?.startsWith('# Role：人生设计师')).toBe(true)
  expect(box.fills[1]?.endsWith('我的情况：我 35 岁，想换行业')).toBe(true)
  await ui.unmount()
})

test('下一步建议点了招式的名：末尾带上 ++招式名，采用后回车就按这招展开', async ($, on) => {
  const asked: { system?: string }[] = []
  const shown: string[] = []
  mock.store(on, { prefs: { style: 'structured', suggest: true } })
  library(on)
  on('command.register', (_$, e) => ({ value: { command: (e as any).name } }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ system: e.system })
    return { value: { isAnswered: true, text: '用对抗式审查过一遍刚才的改动', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)
  on('prompt.suggest', (_$, e) => {
    shown.push((e as any).text)
    return { isShown: true }
  })
  on('turn.complete', (_$, e) => ({ text: e.answer }) as any)
  on('session.start', (_$, e) => ({ cwd: (e as any).cwd }) as any)
  await $.session.start({ source: 'startup', cwd: '/tmp' } as any)
  await $.prompt.submit({ text: '把导出功能做完' } as any)
  await $.turn.complete({ answer: '导出功能做完了，测试通过。', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(asked[0]?.system).toContain('- 对抗式审查：功能做完准备上线')
  // 整段用的长招式不拿来提醒
  expect(asked[0]?.system).not.toContain('人生设计')
  expect(shown).toEqual(['用对抗式审查过一遍刚才的改动 ++对抗式审查'])
})
