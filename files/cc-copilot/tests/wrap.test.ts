import { expect, mock, test } from 'claude-code/testing'

// 测试环境有定时器，只是类型定义里没声明
declare const setTimeout: (fn: (...args: any[]) => void, ms: number) => unknown

const BAND = { component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 120 } } as const

// 一份照着真实收工报告写的回复：结论、等你定的三件事、链接脚本的输出、完整路径
const REPORT = `Jevin，都做完了，本机已生效。

## 结果如何
- 测试 32 个全过。
- 等你定的事见下面。

**等你定的三件事**
1. 试用满意后要不要 push 并发 0.5.0。
2. 共用技能库还是 0.3.1，要不要同步。
   - 从那里重装会装回旧版
3. 要不要加"点名后直接发"的写法？

\`\`\`
## 代码块里的假标题
1. 这一条不算
\`\`\`

## 产出物

file:///home/u/.claude/o/7789c2.js  statusline.js
file:///home/u/.claude/o/d19b37  📂 所在文件夹：files

完整路径：
- \`/home/u/proj/files/statusline.js\`
- \`/home/u/proj/files/cc-copilot/hooks/register.tsx\`（改得最多）
- /home/u/proj/评审/（两家各两轮报告）
- \`~/notes/已经删掉的.md\`
- \`/home/u/proj/tests/hooks/register.tsx\`
`

// real：哪些路径是链接、最后指向哪；toolFails：改文件的工具自己报错；modes：每次往输入框写用的是哪种方式
type World = { files: Record<string, 'file' | 'dir'>; env: Record<string, string>; ran: string[][]; draft: string; real: Record<string, string>; toolFails: boolean; modes: string[] }

// 假的机器：有哪些文件、哪些环境变量；跑过的命令都记下来
function world(on: any, over: Partial<World> = {}) {
  const w: World = {
    files: {
      '/home/u/proj/files/statusline.js': 'file',
      '/home/u/proj/files/cc-copilot/hooks/register.tsx': 'file',
      '/home/u/proj/tests/hooks/register.tsx': 'file',
      '/home/u/proj/评审': 'dir',
      '/home/u/proj/dist/Demo.app': 'dir',
      '/home/u/proj/src/new.ts': 'file',
      '/usr/bin/open': 'file',
    },
    env: { HOME: '/home/u' },
    ran: [],
    draft: '',
    real: {},
    toolFails: false,
    modes: [],
    ...over,
  }
  mock.store(on, { prefs: { style: 'structured', suggest: false } })
  mock.clock(on)
  on('env.get', (_$: unknown, e: any) => ({ value: w.env[e.name] }))
  on('fs.exists', (_$: unknown, e: any) => ({ value: String(e.path) in w.files }))
  on('fs.stat', (_$: unknown, e: any) => {
    const path = String(e.path)
    return { value: { kind: w.files[path] ?? 'file', size: 1, mtimeMs: 0, isLink: path in w.real, realPath: w.real[path] ?? path } }
  })
  on('fs.list', () => ({ deny: 'ENOENT' }))
  on('process.run', (_$: unknown, e: any) => {
    w.ran.push(e.argv)
    return { value: { exitCode: 0, stdout: 'OK', stderr: '' } }
  })
  on('prompt.read', () => ({ value: { text: w.draft, cursor: w.draft.length } }))
  on('prompt.fill', (_$: unknown, e: any) => {
    w.modes.push(e.mode)
    w.draft = e.mode === 'append' ? w.draft + e.text : e.text
    return { isFilled: true }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('command.register', (_$: unknown, e: any) => ({ value: { command: e.name } }))
  on('session.start', (_$: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.messages', () => ({ value: [] }))
  on('turn.start', (_$: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_$: unknown, e: any) => ({ text: e.answer }))
  on('tool.call', () => ({ result: w.toolFails ? { text: 'not found', isError: true } : { text: 'ok' } }) as any)
  on('agent.list', () => ({ value: [] }))
  return w
}

const done = (answer: string) => ({ answer, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' }) as any
const labels = async (ui: any, key: RegExp) => ((await ui.findAll({ type: 'Button' })) as { key: string; props: { label: string } }[]).filter(b => key.test(b.key)).map(b => b.props.label)

test('收工卡：回复里"等你定"的几条和产出物里的文件做成按钮；代码块、缩进的补充、盘上没有的文件不算', async ($, on) => {
  const w = world(on)
  await $.session.start({ source: 'startup', cwd: '/home/u/proj' } as any)
  await $.turn.start({ text: '做完它', turnId: 't1' } as any)
  // 这一轮还用工具新写了一个文件，报告里没提
  await $.tool.call({ tool: 'Write', file_path: '/home/u/proj/src/new.ts', content: 'x' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/home/u/proj/files/statusline.js', agentId: 'a1' } as any)
  await $.turn.complete(done(REPORT))

  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  expect(await labels(ui, /^ask-/)).toEqual(['1 试用满意后要不要 push 并发 0.5.0', '2 共用技能库还是 0.3.1，要不要同步', '3 要不要加"点名后直接发"的写法？'])
  // 短链接和完整路径指的是同一个文件时只留一个；重名的往上带目录，带到分得清；文件夹以 / 结尾；最后是工具写的那个
  expect(await labels(ui, /^file-/)).toEqual(['statusline.js', 'cc-copilot/hooks/register.tsx', '评审/', 'tests/hooks/register.tsx', 'new.ts'])
  // 不在 cmux 里：没有「看改动」，也不往侧栏写东西
  expect(await labels(ui, /^diff$/)).toEqual([])
  expect(w.ran).toEqual([])

  // 点第 2 条：输入框里放上"关于「…」："；已经有字就接在后面
  w.draft = '先说一句'
  await ui.press({ key: 'ask-1' })
  expect(w.draft).toBe('先说一句\n关于「共用技能库还是 0.3.1，要不要同步」：')
  // 点文件：访达里选中；点文件夹：直接打开
  await ui.press({ key: 'file-0' })
  await ui.press({ key: 'file-2' })
  expect(w.ran).toEqual([
    ['open', '-R', '/home/u/proj/files/statusline.js'],
    ['open', '/home/u/proj/评审'],
  ])

  // 窗口窄、一行放不下三条：改成一条一行，话不截断
  const narrow = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', component: 'AbovePrompt', props: { ...BAND.props, bodyColumns: 80 } } as any)
  expect(await labels(narrow, /^ask-/)).toEqual(['1 试用满意后要不要 push 并发 0.5.0', '2 共用技能库还是 0.3.1，要不要同步', '3 要不要加"点名后直接发"的写法？'])
  // 文件一排放不下的收成 +N；点 +N 全摊开（哪个文件都点得到），再点收起
  expect(await labels(narrow, /^file-/)).toEqual(['statusline.js', 'cc-copilot/hooks/register.tsx', '评审/'])
  expect(await labels(narrow, /^files-more$/)).toEqual(['+2'])
  await narrow.press({ key: 'files-more' })
  expect(await labels(narrow, /^file-/)).toEqual(['statusline.js', 'cc-copilot/hooks/register.tsx', '评审/', 'tests/hooks/register.tsx', 'new.ts'])
  expect(await labels(narrow, /^files-more$/)).toEqual(['收起'])
  await narrow.press({ key: 'file-4' })
  expect(w.ran.at(-1)).toEqual(['open', '-R', '/home/u/proj/src/new.ts'])
  await narrow.press({ key: 'files-more' })
  expect(await labels(narrow, /^files-more$/)).toEqual(['+2'])
  await narrow.unmount()

  // 新一轮开始，卡片收掉
  await $.turn.start({ text: '第 1 件：发', turnId: 't2' } as any)
  await ui.redraw()
  expect(await labels(ui, /^(ask|file)-/)).toEqual([])

  // 应用包也是文件夹，但打开它等于启动它：只在访达里选中
  await $.turn.complete(done('打好包了。\n\n## 产出物\n- `/home/u/proj/dist/Demo.app`'))
  await ui.redraw()
  expect(await labels(ui, /^file-/)).toEqual(['Demo.app/'])
  await ui.press({ key: 'file-0' })
  expect(w.ran.at(-1)).toEqual(['open', '-R', '/home/u/proj/dist/Demo.app'])
  await ui.unmount()
})

test('收工卡：只有短链接时用短链接并带上名字；没有可点的东西时不占地方', async ($, on) => {
  world(on, { files: { '/home/u/.claude/o/7789c2.js': 'file' } })
  await $.session.start({ source: 'startup', cwd: '/home/u/proj' } as any)
  await $.turn.start({ text: 'x', turnId: 't1' } as any)
  await $.turn.complete(done('做完了。\n\n产出物：\nfile:///home/u/.claude/o/7789c2.js  状态栏脚本.js\nfile:///home/u/.claude/o/d19b37  📂 所在文件夹：files'))
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  expect(await labels(ui, /^file-/)).toEqual(['状态栏脚本.js'])
  await $.turn.start({ text: 'y', turnId: 't2' } as any)
  await $.turn.complete(done('好的，这个问题的答案是 42。'))
  await ui.redraw()
  expect(await labels(ui, /^(ask|file)-/)).toEqual([])
  expect(await ui.find({ type: 'Text', text: /等你定|文件/ })).toBeUndefined()
  await ui.unmount()
})

test('在 cmux 里：轮次结束把"等你定几件 / 等你回复 / 已回复"写到侧栏，新一轮开始和会话结束时收掉；动过文件才有「看改动」', async ($, on) => {
  const w = world(on, { env: { HOME: '/home/u', CMUX_WORKSPACE_ID: 'WS-1', CMUX_BUNDLED_CLI_PATH: '/app/cmux' } })
  on('session.end', () => ({ sessionId: 's1' }) as any)
  const flush = () => new Promise<void>(r => setTimeout(() => r(), 0))
  const last = () => w.ran.at(-1)
  await $.session.start({ source: 'startup', cwd: '/home/u/proj' } as any)

  await $.turn.start({ text: '做完它', turnId: 't1' } as any)
  await flush()
  expect(last()).toEqual(['/app/cmux', 'clear-status', 'cc_copilot', '--workspace', 'WS-1'])
  await $.tool.call({ tool: 'Edit', file_path: '/home/u/proj/files/statusline.js' } as any)
  await $.turn.complete(done(REPORT))
  await flush()
  expect(last()?.slice(0, 6)).toEqual(['/app/cmux', 'set-status', 'cc_copilot', '等你定 3 件 · 试用满意后要不要 push 并发 0.5.0', '--workspace', 'WS-1'])
  expect(last()).toContain('hand.raised.fill')

  // 这一轮动过文件：有「看改动」，点了在 cmux 里开图形对比
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  await ui.press({ key: 'diff' })
  expect(last()).toEqual(['/app/cmux', 'diff', '--last-turn', '--workspace', 'WS-1', '--title', '这一轮的改动'])
  await ui.unmount()

  // 没动文件的轮次没有「看改动」；最后一句是问句算"等你回复"
  await $.turn.start({ text: '继续', turnId: 't2' } as any)
  await $.turn.complete(done('我看了一下，有两种做法。\n\n你想先做哪一种？'))
  await flush()
  expect(last()?.[3]).toBe('等你回复 · 你想先做哪一种？')
  const again = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  expect(await labels(again, /^diff$/)).toEqual([])
  await again.unmount()

  await $.turn.start({ text: '第一种', turnId: 't3' } as any)
  await $.turn.complete(done('## 已按第一种改完\n测试通过。'))
  await flush()
  expect(last()?.[3]).toBe('已回复 · 已按第一种改完')
  // 是做成了还是卡住了靠一句话猜不准：不标绿色的"做完了"
  expect(last()).toContain('text.bubble')
  await $.turn.start({ text: '再试', turnId: 't3b' } as any)
  await $.turn.complete(done('卡住了，权限不足。'))
  await flush()
  expect(last()?.[3]).toBe('已回复 · 卡住了，权限不足。')
  expect(last()).not.toContain('checkmark.circle.fill')

  // 子代理的轮次不动侧栏；被打断的轮次不写"做完了"
  const before = w.ran.length
  await $.turn.start({ text: '查资料', turnId: 's1', agentId: 'a1' } as any)
  await flush()
  expect(w.ran.length).toBe(before)
  await $.turn.start({ text: '再来', turnId: 't4' } as any)
  await $.turn.complete({ ...done('写到一半'), isAborted: true, reason: 'aborted' })
  await flush()
  expect(last()?.[1]).toBe('clear-status')

  await $.session.end({ reason: 'exit' } as any)
  await flush()
  expect(last()?.[1]).toBe('clear-status')
})

// 下面这些写法都是从真实回复和两家评审里来的：以前要么取不到，要么取错
test('收工卡：一行写完的、带括号说明的小标题、清单里的小标题都认；"无"、否定的标题、被截断的路径不认', async ($, on) => {
  const w = world(on, {
    files: {
      '/tmp/a(1).md': 'file',
      '/tmp/a(1': 'file',
      '/tmp/目录（新版）': 'dir',
      '/tmp/目录（新版': 'dir',
      '/tmp/My Files/demo.md': 'file',
      '/tmp/My': 'dir',
      '/tmp/sample': 'file',
      '/tmp/list.txt': 'file',
      '/home/u/proj/out.md': 'file',
      '/home/u/.claude/o/aaa111.md': 'file',
      '/home/u/.claude/o/bbb222.md': 'file',
      '/home/u/proj/other.md': 'file',
      '/usr/bin/open': 'file',
    },
    // 短链接指向 out.md；另一个短链接没有对应的完整路径
    real: { '/home/u/.claude/o/aaa111.md': '/home/u/proj/out.md', '/home/u/.claude/o/bbb222.md': '/home/u/proj/other.md' },
  })
  await $.session.start({ source: 'startup', cwd: '/home/u/proj' } as any)
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  let turn = 0
  const card = async (answer: string) => {
    turn += 1
    await $.turn.start({ text: 'x', turnId: `t${turn}` } as any)
    await $.turn.complete(done(answer))
    await ui.redraw()
    return { asks: await labels(ui, /^ask-/), files: await labels(ui, /^file-/) }
  }

  // 一行写完的（真实回复里最常见的漏取）
  expect((await card('都排好了。\n\n**等你定**：小红书大号白天要不要登录。不登录的话第 4 条顺延。')).asks).toEqual(['1 小红书大号白天要不要登录'])
  expect((await card('做完了。\n- **等你定一件事**：agy 要不要也能自己点发布？现在铁律里只有总监能点。')).asks).toEqual(['1 agy 要不要也能自己点发布？'])
  expect((await card('只剩一件事等你定：「过年管家」要不要做成片，推荐用 high 版脚本')).asks).toEqual(['1 「过年管家」要不要做成片，推荐用 high 版脚本'])
  // 标题里带着主题的，主题留着
  expect((await card('**小红书名额等你定**：这条现在发还是明天发？')).asks).toEqual(['1 小红书名额：这条现在发还是明天发？'])
  // 小标题后面带括号说明；写在清单里的小标题
  expect((await card('**等你定的 2 件事**（汇报页第 4 节）\n1. 发不发\n2. 换不换账号')).asks).toEqual(['1 发不发', '2 换不换账号'])
  expect((await card('- 已同步\n- **等你定的**：\n  - 要不要撤掉那句\n  - 要不要重录\n- 其余没动')).asks).toEqual(['1 要不要撤掉那句', '2 要不要重录'])
  expect((await card('## 等你决定\n- 用 A 还是 B')).asks).toEqual(['1 用 A 还是 B'])
  // 缩进的"说明："不是小标题，不把后面的条目截掉
  expect((await card('## 待确认\n- 第一项\n  说明：\n  - 补充\n- 第二项')).asks).toEqual(['1 第一项', '2 第二项'])
  // 说的是"没有"
  expect((await card('## 等你定\n- 无\n\n其余照常。')).asks).toEqual([])
  expect((await card('**等你定**：无。')).asks).toEqual([])
  expect((await card('## 无需待确认\n- 已发布\n- 已归档')).asks).toEqual([])
  // 正文里顺口提到，不算
  expect((await card('- 锅偏小是你点名的要求，没修，等你定。\n- **之前为什么不动**：3 件停在"等你定"。')).asks).toEqual([])
  // 超过 5 条：按钮 5 个，另说还有几条
  await card('## 待确认\n- 一\n- 二\n- 三\n- 四\n- 五\n- 六\n- 七')
  expect((await labels(ui, /^ask-/)).length).toBe(5)
  expect(await ui.find({ type: 'Text', text: /还有 2 条在回复里/ })).toBeDefined()

  // 路径：成对的括号留着；带空格的裸路径会被截成另一个真文件，不要；代码块里的命令不算，整行路径算
  expect((await card('## 产出物\n- [文档](/tmp/a(1).md)\n- `/tmp/目录（新版）`\n- /tmp/My Files/demo.md\n- `/tmp/My Files/demo.md`')).files).toEqual(['a(1).md', '目录（新版）/', 'demo.md'])
  expect((await card('产出物（链接脚本没跑成，路径是手写的）：\n```\n/tmp/list.txt\ncat /tmp/sample\n```\n用 `cat /tmp/sample` 可以看。')).files).toEqual(['list.txt'])
  expect((await card('## 产出物\n```bash\ncat /tmp/sample\n```')).files).toEqual([])
  // 一个文件短链接和完整路径各列一遍：只留一个；另一个文件只有短链接：也留着，点了去的是真文件
  expect((await card('产出物\n\nfile:///home/u/.claude/o/aaa111.md  out.md\nfile:///home/u/.claude/o/bbb222.md  other.md\n\n完整路径：\n- `/home/u/proj/out.md`')).files).toEqual(['out.md', 'other.md'])
  await ui.press({ key: 'file-1' })
  expect(w.ran.at(-1)).toEqual(['open', '-R', '/home/u/proj/other.md'])
  // 一行写全的：短链接后面直接跟完整路径
  expect((await card('## 产出物\nfile:///home/u/.claude/o/aaa111.md  /home/u/proj/out.md\nfile:///home/u/.claude/o/d19b37  📂 所在文件夹：proj')).files).toEqual(['out.md'])
  await ui.unmount()
})

test('收工卡的硬线：答复只往输入框后面接；失败的写入不算动过的文件；链接后面是应用包也只选中', async ($, on) => {
  const w = world(on, { files: { '/home/u/proj/a.ts': 'file', '/home/u/.claude/o/ccc333': 'dir', '/apps/Demo.app': 'dir', '/usr/bin/open': 'file' }, env: { HOME: '/home/u', CMUX_WORKSPACE_ID: 'WS-1', CMUX_BUNDLED_CLI_PATH: '/app/cmux' }, real: { '/home/u/.claude/o/ccc333': '/apps/Demo.app' }, toolFails: true })
  // 改文件的工具自己报了错（要替换的文字没找到）
  await $.session.start({ source: 'startup', cwd: '/home/u/proj' } as any)
  await $.turn.start({ text: 'x', turnId: 't1' } as any)
  await $.tool.call({ tool: 'Edit', file_path: '/home/u/proj/a.ts' } as any)
  await $.turn.complete(done('没改成。\n\n## 等你定\n1. 要不要换个办法\n2. 要不要先停\n\n## 产出物\nfile:///home/u/.claude/o/ccc333  Demo'))
  const ui = await $.ui.mount({ plugin: 'cc-copilot', surface: 'terminal', ...BAND } as any)
  // 没写成的文件不上卡片，也没有「看改动」
  expect(await labels(ui, /^file-/)).toEqual(['Demo/'])
  expect(await labels(ui, /^diff$/)).toEqual([])
  // 连点两条：两条都在，原稿和它末尾的空格一个字不少
  w.draft = '草稿  '
  await Promise.all([ui.press({ key: 'ask-0' }), ui.press({ key: 'ask-1' })])
  expect(w.modes).toEqual(['append', 'append'])
  expect(w.draft.startsWith('草稿  \n')).toBe(true)
  expect(w.draft).toContain('关于「要不要换个办法」：')
  expect(w.draft).toContain('关于「要不要先停」：')
  // 短链接没有扩展名，后面却是个应用包：只选中
  await ui.press({ key: 'file-0' })
  expect(w.ran.filter(a => a[0] === 'open').at(-1)).toEqual(['open', '-R', '/apps/Demo.app'])
  await ui.unmount()
})
