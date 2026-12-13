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

type World = { files: Record<string, 'file' | 'dir'>; env: Record<string, string>; ran: string[][]; draft: string }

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
    ...over,
  }
  mock.store(on, { prefs: { style: 'structured', suggest: false } })
  mock.clock(on)
  on('env.get', (_$: unknown, e: any) => ({ value: w.env[e.name] }))
  on('fs.exists', (_$: unknown, e: any) => ({ value: String(e.path) in w.files }))
  on('fs.stat', (_$: unknown, e: any) => ({ value: { kind: w.files[String(e.path)] ?? 'file', size: 1, mtimeMs: 0 } }))
  on('fs.list', () => ({ deny: 'ENOENT' }))
  on('process.run', (_$: unknown, e: any) => {
    w.ran.push(e.argv)
    return { value: { exitCode: 0, stdout: 'OK', stderr: '' } }
  })
  on('prompt.read', () => ({ value: { text: w.draft, cursor: w.draft.length } }))
  on('prompt.fill', (_$: unknown, e: any) => {
    w.draft = e.text
    return { isFilled: true }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('command.register', (_$: unknown, e: any) => ({ value: { command: e.name } }))
  on('session.start', (_$: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.messages', () => ({ value: [] }))
  on('turn.start', (_$: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_$: unknown, e: any) => ({ text: e.answer }))
  on('tool.call', () => ({ result: { text: 'ok' } }))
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
  // 列了真实路径就不用短链接；重名的带上上一级目录；文件夹以 / 结尾；最后是工具写的那个
  expect(await labels(ui, /^file-/)).toEqual(['statusline.js', 'hooks/register.tsx', '评审/', 'hooks/register.tsx', 'new.ts'])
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
  expect(await labels(narrow, /^file-/)).toEqual(['statusline.js', 'hooks/register.tsx', '评审/'])
  expect(await labels(narrow, /^files-more$/)).toEqual(['+2'])
  await narrow.press({ key: 'files-more' })
  expect(await labels(narrow, /^file-/)).toEqual(['statusline.js', 'hooks/register.tsx', '评审/', 'hooks/register.tsx', 'new.ts'])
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

test('在 cmux 里：轮次结束把"等你定几件 / 等你回复 / 做完了"写到侧栏，新一轮开始和会话结束时收掉；动过文件才有「看改动」', async ($, on) => {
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
  expect(last()?.[3]).toBe('做完了 · 已按第一种改完')
  expect(last()).toContain('checkmark.circle.fill')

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
