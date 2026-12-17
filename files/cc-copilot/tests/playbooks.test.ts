import { expect, mock, test } from 'claude-code/testing'

// 测试环境有定时器，只是类型定义里没声明
declare const setTimeout: (fn: (...args: any[]) => void, ms: number) => unknown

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
  // 正文不长，但写明了整段用
  '天赋.md': '---\n名称: 天赋\n何时用: 想找到自己的优势\n用法: 整段\n出处: 某文 https://example.com/a:b\n---\n# Role：天赋挖掘机\n\n---\n每次只问一个问题。',
  // 缺"何时用"，不算招式，要在面板里报出来
  '随手记.md': '---\n名称: 随手记\n---\n没写何时用',
  '_说明.md': '这是说明文件，不是招式',
  // 下划线开头 = 暂时停用，哪怕格式完整也不能读进来
  '_停用.md': card('旧方案', '任何时候', '停用占位_不应进请求'),
  // 名字里带空格
  'AI 产品.md': card('AI 产品', '评估一个 AI 产品点子', '从用户、付费、交付三方面评估【点子】。'),
  // 名字里带空格，还以标点结尾
  '客户 方案！.md': card('客户 方案！', '给客户写方案', '面向【客户】写方案。'),
}

// 假的招式库：自带的在插件目录 playbooks/，自己攒的在主目录 .claude/cc-playbooks/
function library(on: any, own: Record<string, string> = OWN) {
  const dirOf = (p: string) => (/cc-playbooks/.test(p) ? own : /playbooks/.test(p) ? BUILTIN : null)
  on('env.get', (_$: unknown, e: any) => ({ value: e.name === 'HOME' ? '/home/u' : undefined }))
  on('fs.exists', (_$: unknown, e: any) => ({ value: dirOf(String(e.path)) !== null }))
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

// 带招式库时提示词分成两块（招式库在前、可缓存），拼起来再断言
const flat = (prompt: unknown) => (typeof prompt === 'string' ? prompt : (prompt as { text: string }[]).map(b => b.text).join(''))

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
    asked.push({ system: e.system, prompt: flat(e.prompt) })
    return { value: { isAnswered: true, text: '招式：根因排查、第一性原理、不存在的招式\n\n排查飞书推送漏发：先说根本原因……', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.redraw()
  await ui.press({ key: 'enhance' })
  const prompt = asked[0]?.prompt ?? ''
  expect(asked[0]?.system).toContain('最多用一条')
  expect(asked[0]?.system).toContain('第一行只写"招式：名称"')
  // 用户的意图排在招式前面；自动挑的招式不能替用户加动作
  expect(asked[0]?.system).toContain('意图不能变')
  expect(asked[0]?.system).toContain('不因为招式而加进去')
  expect(asked[0]?.system).toContain('草稿是提问、评估、复盘的，只要结论和改法，不写成动手改')
  // 自己攒的排在自带的前面；整段用的长招式、格式不对的文件不进清单
  expect(prompt).toContain('招式库：\n### AI 产品')
  expect(prompt.indexOf('### 双层解释')).toBeLessThan(prompt.indexOf('### 根因排查'))
  expect(prompt).not.toContain('人生设计')
  expect(prompt).not.toContain('天赋')
  expect(prompt).not.toContain('随手记')
  expect(prompt).not.toContain('停用占位_不应进请求')
  expect(prompt.endsWith('草稿：\n飞书推送昨晚又漏了一条大新闻，帮我修一下，上次修过一回了')).toBe(true)
  // 招式库排在会变的内容前面（这一块标了缓存；测试环境里两块会被拼成一段）
  expect(prompt.startsWith('招式库：')).toBe(true)
  expect(box.fills).toEqual(['排查飞书推送漏发：先说根本原因……'])
  await ui.redraw()
  // 模型编出来的招式名不算
  expect(await ui.find({ type: 'Text', text: /已增强（用了招式：根因排查、第一性原理，/ })).toBeDefined()
  await ui.press({ key: 'undo' })
  expect(box.fills[1]).toBe('飞书推送昨晚又漏了一条大新闻，帮我修一下，上次修过一回了')
  await ui.unmount()
})

test('模型判断不用招式、或没按格式回答时，照常增强', async ($, on) => {
  // 标记行加粗、整段包进代码块、把"无"写成"不用"，都认得出来
  const replies = ['招式：无\n\n把标题改成红色', '把标题改成红色', '**招式：无**\n\n把标题改成红色', '```\n招式：不用\n\n把标题改成红色\n```']
  mock.store(on)
  library(on)
  const box = composer(on, '标题改红')
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: replies.shift(), usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  for (let i = 0; i < 4; i++) {
    box.draft = '标题改红'
    await ui.redraw()
    await ui.press({ key: 'enhance' })
    expect(box.fills.at(-1)).toBe('把标题改成红色')
    await ui.redraw()
    expect(await ui.find({ type: 'Text', text: /已增强（草稿短，只理顺没展开，/ })).toBeDefined()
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
    asked.push({ system: e.system, prompt: flat(e.prompt) })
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
  // 不给 env.get、fs.exists、fs.list 垫实现：相当于引擎拒绝了这些调用
  const box = composer(on, '把这段话改得更清楚一点，面向第一次接触的读者来写')
  on('session.messages', () => ({ value: [] }) as any)
  on('fs.read', () => ({ deny: 'ENOENT' }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: '改写这段话', usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.redraw()
  await ui.press({ key: 'enhance' })
  expect(box.fills).toEqual(['改写这段话'])
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /招式库有 2 处没读进来，打开招式库看原因/ })).toBeDefined()
  await ui.unmount()
  // 面板里说得出是哪里读不了、为什么
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  expect(await pane.find({ type: 'Text', text: /没读进来：.*自己攒的招式目录找不到.*自带的招式目录读不了/ })).toBeDefined()
  await pane.unmount()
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
    asked.push({ system: e.system, prompt: flat(e.prompt) })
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

  // 正文里的 ++ 不是标记：结尾的 c++、i++ 原样发出去，一个字也不少
  for (const text of ['我想学 c++ 入门', '帮我把这个脚本改成 c++', '为什么这段循环里要用 i++', '解释 c++ 设计', '评级从 A+ 升到 A++', '代码 ++审']) {
    const plain = await $.prompt.submit({ text, origin: { kind: 'composer' } } as any)
    expect((plain as any).drop).toBeUndefined()
    expect((plain as any).text).toBe(text)
  }
  expect(asked.length).toBe(1)

  // 名字带空格的招式、名字后面顺手打了句号，都认
  box.draft = ''
  const spaced = await $.prompt.submit({ text: '做个帮人写周报的小工具 ++AI 产品。', origin: { kind: 'composer' } } as any)
  expect((spaced as any).drop).toContain('招式「AI 产品」')
  await new Promise(r => setTimeout(r, 0))
  expect(asked[1]?.prompt.endsWith('草稿：\n做个帮人写周报的小工具')).toBe(true)

  // 名字本身以标点结尾的招式也认，不会漏成直接发送
  box.draft = ''
  const punct = await $.prompt.submit({ text: '改标题 ++客户 方案！', origin: { kind: 'composer' } } as any)
  expect((punct as any).drop).toContain('招式「客户 方案！」')
  await new Promise(r => setTimeout(r, 0))
})

test('++招式名 对得上好几招时拦下来让用户挑；整段用的招式、没写草稿的点名，把正文放进输入框', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on)
  library(on, { ...OWN, '代码审查清单.md': card('代码审查清单', '提交前自查', '逐项对照【清单】。') })
  const box = composer(on, '')
  let asked = 0
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => {
    asked += 1
    return { value: { isAnswered: true, text: '招式：无\n\n改写', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)

  const vague = await $.prompt.submit({ text: '改完了 ++审查', origin: { kind: 'composer' } } as any)
  expect((vague as any).drop).toContain('对得上好几招')
  expect((vague as any).drop).toContain('对抗式审查')
  expect((vague as any).drop).toContain('代码审查清单')

  // 整段用的招式：不过模型，正文在前、草稿附在后面
  const whole = await $.prompt.submit({ text: '我 35 岁想转行 ++人生设计', origin: { kind: 'composer' } } as any)
  expect((whole as any).drop).toContain('放入招式「人生设计」')
  await clock.advance(200)
  expect(box.fills.at(-1)?.endsWith('我的情况：我 35 岁想转行')).toBe(true)

  // 没写草稿只点名：把这一招的正文放进输入框
  box.draft = ''
  const bare = await $.prompt.submit({ text: '++根因排查', origin: { kind: 'composer' } } as any)
  expect((bare as any).drop).toContain('放入招式「根因排查」')
  await clock.advance(200)
  expect(box.fills.at(-1)).toBe('先说根本原因：【现象】。只修根本原因，修完跑测试。')
  expect(asked).toBe(0)
})

test('输入框里打 ++ 弹出招式清单：能按名字、别名、何时用筛选；c++ 这种正文不弹', async ($, on) => {
  mock.store(on)
  mock.clock(on)
  library(on, { ...OWN, '方案.md': card('方案', '写方案', '写【方案】。'), '方案评审.md': card('方案评审', '评审别人的方案', '评审【方案】。') })
  on('command.register', (_$, e) => ({ value: { command: (e as any).name } }) as any)
  on('session.start', (_$, e) => ({ cwd: (e as any).cwd }) as any)
  on('prompt.autocomplete', () => ({ suggestions: [] }) as any)
  await $.session.start({ source: 'startup', cwd: '/tmp' } as any)
  const ask = async (text: string) => {
    const start = text.search(/\S+$/)
    const r = await ($.prompt as any).autocomplete({ text, cursor: text.length, token: text.slice(start), start } as any)
    return (r as any).suggestions as { text: string; label: string; description: string }[]
  }
  const all = await ask('推送又漏了 ++')
  // 自己攒的排前面；整段用的也列出来，停用的和格式不对的不列
  expect(all[0]?.label).toBe('++AI 产品')
  expect(all[0]?.description).toBe('我攒的 · 评估一个 AI 产品点子')
  expect(all.map(r => r.label)).toContain('++人生设计')
  expect(all.map(r => r.label)).not.toContain('++旧方案')
  expect(all.find(r => r.label === '++根因排查')?.description).toBe('修 bug、报错')
  // 按别名搜；中文后面直接连着打 ++ 也行，选中后前面的字保留
  expect((await ask('推送又漏了++bug')).map(r => r.text)).toEqual(['推送又漏了++根因排查'])
  // 按"何时用"搜
  expect((await ask('++上线')).map(r => r.label)).toEqual(['++对抗式审查'])
  // 已经打全了就不再弹；正文里的 c++ 不弹
  expect(await ask('推送又漏了 ++根因排查')).toEqual([])
  expect(await ask('我想学 c++')).toEqual([])
  // 打全了「方案」：只再提示名字更长的「方案评审」，名字里带"方案"的「客户 方案！」不再陪着弹
  expect((await ask('写一份 ++方')).map(r => r.label)).toEqual(['++方案', '++方案评审', '++客户 方案！'])
  expect((await ask('写一份 ++方案')).map(r => r.label)).toEqual(['++方案评审'])
})

test('增强还在跑时用户自己改了输入框：不覆盖他新打的字，增强稿留着等他点「用增强稿」', async ($, on) => {
  mock.store(on)
  library(on)
  const box = composer(on, '改标题')
  let answer: (v: unknown) => void = () => {}
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => new Promise(r => (answer = r)) as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.redraw()
  const job = ui.press({ key: 'enhance' })
  await new Promise(r => setTimeout(r, 0))
  box.draft = '只看不改'
  answer({ value: { isAnswered: true, text: '招式：无\n\n把标题改得更醒目', usage: { inputTokens: 1, outputTokens: 1 } } })
  await job
  expect(box.draft).toBe('只看不改')
  expect(box.fills).toEqual([])
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /增强稿已备好.*没有覆盖/ })).toBeDefined()
  await ui.press({ key: 'ready' })
  expect(box.draft).toBe('把标题改得更醒目')
  // 换上之后还能撤回到他自己打的那一版
  await ui.redraw()
  await ui.press({ key: 'undo' })
  expect(box.draft).toBe('只看不改')
  await ui.unmount()
})

test('模型把正文写到了标记行上：整段保留，不吞正文；【待补充】没填就回车会先拦一次', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on)
  library(on)
  const box = composer(on, '')
  const replies = ['招式：无。标题改红\n其余不动', '招式：无，先别发布\n只写草稿', '招式：根因排查\n\n排查【待补充：哪个页面】的按钮']
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: replies.shift(), usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)

  await $.prompt.submit({ text: '标题改红，其余不动 ++', origin: { kind: 'composer' } } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(box.fills.at(-1)).toBe('招式：无。标题改红\n其余不动')

  // "无"后面跟着的短句是用户的限制条件，不是编出来的招式名
  box.draft = ''
  await $.prompt.submit({ text: '写个发布说明 ++', origin: { kind: 'composer' } } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(box.fills.at(-1)).toBe('招式：无，先别发布\n只写草稿')

  box.draft = ''
  await $.prompt.submit({ text: '按钮点了没反应 ++', origin: { kind: 'composer' } } as any)
  await new Promise(r => setTimeout(r, 0))
  const gap = '排查【待补充：哪个页面】的按钮'
  expect(box.fills.at(-1)).toBe(gap)
  const first = await $.prompt.submit({ text: gap, origin: { kind: 'composer' } } as any)
  expect((first as any).drop).toContain('【待补充】没填')
  // 被拦之后用户马上接着打字：等引擎放回文字的那一下过去后，不拿旧内容盖掉他新打的字
  const before = box.fills.length
  box.draft = '排查登录页的按钮'
  await clock.advance(200)
  expect(box.fills.length).toBe(before)
  expect(box.draft).toBe('排查登录页的按钮')
  // 同样的内容再回车：照发
  const second = await $.prompt.submit({ text: gap, origin: { kind: 'composer' } } as any)
  expect((second as any).drop).toBeUndefined()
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
    asked.push({ system: e.system, prompt: flat(e.prompt) })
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

  // 写了"用法: 整段"的短招式同样不过模型；正文里的 --- 和出处里的冒号不影响解析
  box.draft = ''
  await ui.press({ key: 'pick-天赋' })
  expect(asked.length).toBe(1)
  expect(box.fills[2]).toBe('# Role：天赋挖掘机\n\n---\n每次只问一个问题。')
  await ui.unmount()
})

test('下一步建议点了招式的名：末尾带上 ++招式名，采用后回车就按这招展开', async ($, on) => {
  const asked: { system?: string }[] = []
  const shown: string[] = []
  const replies = ['用对抗式审查过一遍刚才的改动\n招式：对抗式审查', '招式：对抗式审查\n\n对导出功能做对抗式审查', '先不用对抗式审查，跑一遍测试']
  composer(on, '')
  mock.store(on, { prefs: { suggest: true } })
  library(on)
  on('command.register', (_$, e) => ({ value: { command: (e as any).name } }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ system: e.system })
    // 建议里点不点名，由模型在第二行明说；不从第一行的文字里猜
    return { value: { isAnswered: true, text: replies.shift(), usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  on('session.messages', () => ({ value: [] }) as any)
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

  // 原样采用这条建议再回车：先被拦下按这一招展开，不会直接发出去
  const taken = await $.prompt.submit({ text: shown[0], origin: { kind: 'composer' } } as any)
  expect((taken as any).drop).toContain('招式「对抗式审查」')
  await new Promise(r => setTimeout(r, 0))

  // 建议的文字里提到了招式名、但模型没在第二行点名（比如"先不用……"）：不挂 ++
  await $.prompt.submit({ text: '好' } as any)
  await $.turn.complete({ answer: '好的。', durationMs: 1, isAborted: false, turnId: 't2', reason: 'end_turn' } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(shown.at(-1)).toBe('先不用对抗式审查，跑一遍测试')
})

test('结果钉在输入框下面；末尾加 -- 回车换回原稿，之后 -- 不再被拦', async ($, on) => {
  const pins: (string | undefined)[] = []
  mock.store(on)
  const clock = mock.clock(on)
  library(on)
  const box = composer(on, '')
  on('session.messages', () => ({ value: [] }) as any)
  on('ui.status', (_$, e) => {
    pins.push((e as any).text)
    return { value: undefined } as any
  })
  on('model.complete', () => ({ value: { isAnswered: true, text: '招式：根因排查\n\n排查登录页点击无反应', usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)

  await $.prompt.submit({ text: '登录页点了没反应 ++', origin: { kind: 'composer' } } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(box.fills.at(-1)).toBe('排查登录页点击无反应')
  expect(pins[0]).toContain('正在增强')
  expect(pins.at(-1)).toContain('已增强 · 招式：根因排查')
  expect(pins.at(-1)).toContain('回车发送')
  expect(pins.at(-1)).toContain('ctrl+x u 换回原稿')

  const undone = await $.prompt.submit({ text: '排查登录页点击无反应 --', origin: { kind: 'composer' } } as any)
  expect((undone as any).drop).toContain('已换回')
  // 等引擎把被拦的文字放回输入框之后才换成原稿
  expect(box.fills.at(-1)).toBe('排查登录页点击无反应')
  box.draft = '排查登录页点击无反应 --'
  await clock.advance(200)
  expect(box.fills.at(-1)).toBe('登录页点了没反应')
  expect(pins.at(-1)).toBeUndefined()

  // 没有待撤销的增强时，以 -- 结尾的话照常发送
  const plain = await $.prompt.submit({ text: 'git log --', origin: { kind: 'composer' } } as any)
  expect((plain as any).drop).toBeUndefined()
})

test('草稿末尾 ++? 回车：当场打开招式库，草稿先收起来让面板拿到键盘；选一招就按它改写这段草稿', async ($, on) => {
  const asked: { prompt: string }[] = []
  mock.store(on)
  const clock = mock.clock(on)
  library(on)
  const box = composer(on, '')
  const opened: string[] = []
  on('ui.open', (_$, e) => {
    opened.push((e as any).id)
    return { value: { isPlaced: true } } as any
  })
  on('ui.close', () => ({ value: undefined }) as any)
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ prompt: flat(e.prompt) })
    return { value: { isAnswered: true, text: '招式：根因排查\n\n排查登录页点击无反应', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)

  const r = await $.prompt.submit({ text: '登录页点了没反应 ++？', origin: { kind: 'composer' } } as any)
  // 面板在这次回车的处理里就打开了，不等定时器
  expect(opened).toEqual(['playbooks'])
  expect((r as any).drop).toContain('招式库')
  // 引擎把被拦的原文放回输入框。输入框有字时面板拿不到键盘：把草稿收起来、清空输入框，再要一次键盘
  box.draft = '登录页点了没反应 ++？'
  await clock.advance(200)
  expect(box.fills).toEqual([''])
  expect(opened).toEqual(['playbooks', 'playbooks'])
  // 选一招：用的是收起来的那段草稿，不带标记
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await ui.press({ key: 'pick-根因排查' })
  expect(asked[0]?.prompt.endsWith('草稿：\n登录页点了没反应')).toBe(true)
  expect(box.fills.at(-1)).toBe('排查登录页点击无反应')
  await ui.unmount()
})

test('系统提示词里多两节：招式库在哪、怎么存；收尾时"等你定"和"产出物"怎么写', async ($, on) => {
  on('prompt.compose', () => ({ sections: [{ id: 'core', text: '原有内容', scope: 'shared' }] }) as any)
  const r = await ($.prompt as any).compose({ model: 'claude-x', promptModel: 'claude-x', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] })
  const added = r.sections as { id: string; text: string; scope: string }[]
  const mine = added.find(x => x.id === 'cc-copilot:playbooks')
  expect(added.map(x => x.id)).toEqual(['core', 'cc-copilot:playbooks', 'cc-copilot:wrap'])
  expect(added.at(-1)?.scope).toBe('session')
  expect(added.at(-1)?.text).toContain('等你定')
  expect(added.at(-1)?.text).toContain('产出物')
  expect(mine?.id).toBe('cc-copilot:playbooks')
  expect(mine?.scope).toBe('session')
  expect(mine?.text).toContain('~/.claude/cc-playbooks/')
  expect(mine?.text).toContain('_说明.md')
})

test('直接回车也能用招：系统提示词里带招式目录，由主对话看上下文挑；关掉开关、读不了文件时不带', async ($, on) => {
  mock.store(on)
  library(on, {
    ...OWN,
    '接着推进.md': '---\n名称: 接着推进\n何时用: 只说继续，没说做哪件\n常说: 继续, 你自主完成\n---\n把【没做完的事】往下推进。',
    '极限.md': '---\n名称: 极限\n何时用: 大幅优化\n用法: 点名\n---\n删掉一半代码。',
  })
  on('command.register', () => ({ value: undefined }) as any)
  on('session.start', (_$, e) => ({ cwd: (e as any).cwd }) as any)
  on('prompt.compose', () => ({ sections: [{ id: 'core', text: '原有内容', scope: 'shared' }] }) as any)
  const compose = async (tools: string[]) =>
    ((await ($.prompt as any).compose({ model: 'm', promptModel: 'm', surfaces: ['terminal'], tools, outputStyle: null, traits: [] })).sections as { id: string; text: string }[]).find(x => x.id === 'cc-copilot:route')?.text
  await $.session.start({ source: 'startup', cwd: '/tmp' } as any)

  const text = (await compose(['Read', 'Bash']))!
  expect(text).toContain('接着推进：只说继续，没说做哪件（"继续""你自主完成"） → /home/u/.claude/cc-playbooks/接着推进.md')
  expect(text).toContain('根因排查')
  // 只给目录不给正文；整段用的、只点名的、停用的不进目录
  expect(text).not.toContain('往下推进。')
  expect(text).not.toContain('人生设计')
  expect(text).not.toContain('极限')
  expect(text).not.toContain('旧方案')
  // 用了招也不能改变用户要的是什么：只问不改、先别动手一直算数、不编清单外的招
  expect(text).toContain('就只给结论和改法，不动文件')
  expect(text).toContain('在他放开之前一直算数')
  expect(text).toContain('不因为用了招就多改文件、多派活、多发布、多删除、多花钱')
  expect(text).toContain('只从下面的清单里挑')
  // 同一会话里一字不变，不然提示词缓存会作废
  expect(await compose(['Read'])).toBe(text)
  expect(await compose(['Bash'])).toBeUndefined()

  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.press({ key: 'more' })
  await ui.redraw()
  await ui.press({ key: 'playbook' })
  expect(await compose(['Read'])).toBeUndefined()
  await ui.unmount()
})

test('增强看得到助手最后那条长回复的结尾：要用户定的事都写在那里', async ($, on) => {
  const asked: string[] = []
  mock.store(on)
  library(on)
  composer(on, '按第二个来')
  on('session.messages', () => ({ value: [
    { role: 'user', text: '选个方案', toolUses: [] },
    { role: 'assistant', text: `开头结论。${'中间过程。'.repeat(600)}等你定：1. 用甲方案 2. 用乙方案`, toolUses: [] },
  ] }) as any)
  on('model.complete', (_$, e) => {
    asked.push(flat(e.prompt))
    return { value: { isAnswered: true, text: '招式：无\n\n用乙方案', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.press({ key: 'enhance' })
  expect(asked[0]).toContain('开头结论')
  expect(asked[0]).toContain('2. 用乙方案')
  expect(asked[0]!.length).toBeLessThan(4000)
  await ui.unmount()
})

test('增强还在跑时去招式库选招：不接新活，收起来的草稿不丢', async ($, on) => {
  mock.store(on)
  library(on)
  const box = composer(on, '改标题')
  let answer: (v: unknown) => void = () => {}
  let closed = 0
  on('session.messages', () => ({ value: [] }) as any)
  on('ui.toast', () => ({ value: undefined }) as any)
  on('ui.close', () => {
    closed += 1
    return { value: undefined } as any
  })
  on('model.complete', () => new Promise(r => (answer = r)) as any)
  const band = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await band.redraw()
  const job = band.press({ key: 'enhance' })
  await new Promise(r => setTimeout(r, 0))
  // 这时在面板里点一招：被拒绝，面板不关，输入框和草稿都不动
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await pane.press({ key: 'pick-根因排查' })
  expect(closed).toBe(0)
  expect(box.fills).toEqual([])
  expect(box.draft).toBe('改标题')
  answer({ value: { isAnswered: true, text: '招式：无\n\n把标题改得更醒目', usage: { inputTokens: 1, outputTokens: 1 } } })
  await job
  expect(box.draft).toBe('把标题改得更醒目')
  await pane.unmount()
  await band.unmount()
})

test('招式库面板「存成新招式」：把草稿包成一句请求放回输入框，交给主对话去存；可撤销', async ($, on) => {
  mock.store(on)
  library(on)
  const box = composer(on, '像一位凌晨 3 点会被叫醒的工程师那样审查这段代码')
  on('ui.close', () => ({ value: undefined }) as any)
  on('ui.toast', () => ({ value: undefined }) as any)
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await pane.press({ key: 'save' })
  expect(box.draft).toBe('把下面这段提示词存进招式库：\n\n像一位凌晨 3 点会被叫醒的工程师那样审查这段代码')
  await pane.unmount()
  const band = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await band.press({ key: 'undo' })
  expect(box.draft).toBe('像一位凌晨 3 点会被叫醒的工程师那样审查这段代码')
  await band.unmount()

  // 输入框是空的：不动输入框
  box.draft = ''
  const before = box.fills.length
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await again.press({ key: 'save' })
  expect(box.fills.length).toBe(before)
  await again.unmount()
})

test('改写已经写了半截进输入框，这时用户动了输入框：原稿留在撤销里，换上增强稿之后也能撤回原稿', async ($, on) => {
  mock.store(on)
  library(on)
  const original = '把首页加载速度优化一下，现在首屏要等五六秒'
  const better = '把首页首屏加载时间从五六秒降到两秒以内：先量出最慢的三处，再逐个处理，每处改完报改前改后的数字。'
  const box = { draft: original, fills: [] as string[] }
  on('prompt.read', () => ({ value: { text: box.draft, cursor: box.draft.length } }) as any)
  // 第一次写进去的是流式的半截稿：模拟用户紧跟着在它后面敲了一个字
  on('prompt.fill', (_$: unknown, e: any) => {
    box.fills.push(e.text)
    box.draft = box.fills.length === 1 ? `${e.text}！` : e.text
    return { isFilled: true } as any
  })
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: `招式：无\n\n${better}`, usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.redraw()
  await ui.press({ key: 'enhance' })
  // 用户动过，不再覆盖；原稿这时只在撤销里
  expect(box.draft).toBe(`${better}！`)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /增强稿已备好.*原稿按撤销换回/ })).toBeDefined()
  await ui.press({ key: 'ready' })
  expect(box.draft).toBe(better)
  await ui.redraw()
  await ui.press({ key: 'undo' })
  expect(box.draft).toBe(original)
  await ui.unmount()
})

test('招式库开着时又在输入框里打了字：存招式、再开一次、选招都不丢字，收起的那段接在前面', async ($, on) => {
  const asked: { prompt: string }[] = []
  mock.store(on)
  const clock = mock.clock(on)
  library(on)
  const box = composer(on, '')
  on('ui.open', () => ({ value: { isPlaced: true } }) as any)
  on('ui.close', () => ({ value: undefined }) as any)
  on('ui.toast', () => ({ value: undefined }) as any)
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', (_$, e) => {
    asked.push({ prompt: flat(e.prompt) })
    return { value: { isAnswered: true, text: '招式：根因排查\n\n排查登录和注册两个页面', usage: { inputTokens: 1, outputTokens: 1 } } } as any
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)
  const park = async (text: string) => {
    await $.prompt.submit({ text: `${text} ++？`, origin: { kind: 'composer' } } as any)
    box.draft = `${text} ++？`
    await clock.advance(200)
    expect(box.draft).toBe('')
  }

  // 点「存成新招式」：收起的那段和后打的字都在（关面板放回草稿走的是同一个取稿函数，测试环境触发不了关面板，那条真机测）
  await park('登录页点了没反应')
  box.draft = '注册页也一样'
  const first = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await first.press({ key: 'save' })
  expect(box.draft).toBe('把下面这段提示词存进招式库：\n\n登录页点了没反应\n注册页也一样')
  await first.unmount()
  box.draft = ''

  // 面板开着又打了字，再开一次招式库：两段都收着
  await park('登录页点了没反应')
  box.draft = '注册页也一样 ++？'
  await $.prompt.submit({ text: '注册页也一样 ++？', origin: { kind: 'composer' } } as any)
  await clock.advance(200)
  expect(box.draft).toBe('')
  // 这时又打了一句再选招：三段都交给模型，一句不少
  box.draft = '昨天还好好的'
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' } as any)
  await pane.press({ key: 'pick-根因排查' })
  expect(asked[0]?.prompt.endsWith('草稿：\n登录页点了没反应\n注册页也一样\n昨天还好好的')).toBe(true)
  expect(box.draft).toBe('排查登录和注册两个页面')
  await pane.unmount()
})

test('标记行和补全的边角：正文首尾都是代码块不被剥坏；**招式**：和加号分隔都认；光标停在【待补充】上', async ($, on) => {
  mock.store(on)
  library(on)
  const fills: { text: string; cursor?: number }[] = []
  const box = { draft: '' }
  on('prompt.read', () => ({ value: { text: box.draft, cursor: box.draft.length } }) as any)
  on('prompt.fill', (_$: unknown, e: any) => {
    fills.push({ text: e.text, cursor: e.cursor })
    box.draft = e.text
    return { isFilled: true } as any
  })
  const twoBlocks = '```sql\nSELECT 1;\n```\n对比下面这段，说明两者输出为什么不同：\n```json\n{"a":1}\n```'
  const replies = [twoBlocks, '**招式**：根因排查 + 第一性原理\n\n给《克劳德队长》的【栏目名】查问题：【待补充：哪一期】打不开']
  on('session.messages', () => ({ value: [] }) as any)
  on('model.complete', () => ({ value: { isAnswered: true, text: replies.shift(), usage: { inputTokens: 1, outputTokens: 1 } } }) as any)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as any)

  await $.prompt.submit({ text: '对比这两段的输出，说清楚差别在哪里 ++', origin: { kind: 'composer' } } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(box.draft).toBe(twoBlocks)

  box.draft = ''
  await $.prompt.submit({ text: '这一期打不开，帮我查查是哪里出了问题 ++', origin: { kind: 'composer' } } as any)
  await new Promise(r => setTimeout(r, 0))
  expect(box.draft.startsWith('给《克劳德队长》')).toBe(true)
  // 光标在【待补充】上，不在前面的【栏目名】上
  expect(fills.at(-1)?.cursor).toBe(box.draft.indexOf('【待补充'))

  // foo_++ 是正文，不当成增强标记
  const code = await $.prompt.submit({ text: '变量名 foo_++', origin: { kind: 'composer' } } as any)
  expect((code as any).drop).toBeUndefined()
})
