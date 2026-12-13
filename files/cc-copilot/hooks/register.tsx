// 输入框上方的助手栏：
// 1. 「✨ 增强」按所选风格改写草稿（可选，不点就不发生），会参考最近对话、这几轮读写过的文件和命令、项目 CLAUDE.md 开头，原稿可撤销；栏里写明参考了什么；
//    进行中可点「取消」，超过 60 秒自动放弃，两种情况原稿都不动；
//    键盘党：草稿末尾加 ++ 再回车，不发送，改为增强后放回输入框；
// 2. 每轮结束后预测"下一步"，作为栏内提示和输入框灰字建议（Tab 采用），可关；
// 3. 「专家」开关：增强和建议先判断任务属于哪个领域，按该领域行家的标准来写；
// 4. 招式库：一招一个 .md 文件的好提示词（自带的在插件 playbooks/，自己攒的在 ~/.claude/cc-playbooks/）。
//    增强时自动挑对得上的招式融进草稿；「招式库」面板里可以点名用某一招；草稿末尾 ++招式名 回车也行；
//    "下一步"建议在合适的节点会提醒用哪一招。解决的是"好提示词到用的时候想不起来"；
// 5. 子代理可见：栏里实时显示每个子代理正在做的那一步，「子代理」面板里看派单原文、最近动作和回报。
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentTrack, Busy, Playbook, Prefs, Style } from '../types'

const suggestion = atom({ plugin: 'cc-copilot', key: 'suggestion' } as const, null as string | null)
const busy = atom({ plugin: 'cc-copilot', key: 'busy' } as const, null as Busy)
const undo = atom({ plugin: 'cc-copilot', key: 'undo' } as const, null as string | null)
const note = atom({ plugin: 'cc-copilot', key: 'note' } as const, null as string | null)
const prefs = atom({ plugin: 'cc-copilot', key: 'prefs' } as const, { style: 'structured', suggest: true, expert: true, playbook: true } as Prefs)
const isOpen = atom({ plugin: 'cc-copilot', key: 'isOpen' } as const, false)
const agents = atom({ plugin: 'cc-copilot', key: 'agents' } as const, [] as AgentTrack[])
const playbooks = atom({ plugin: 'cc-copilot', key: 'playbooks' } as const, [] as Playbook[])
// 招式库目录里格式不对、没读进来的文件名；面板里说出来，免得存了一招却不知道它没生效
const skipped = atom({ plugin: 'cc-copilot', key: 'skipped' } as const, [] as string[])

const STYLES: readonly { id: Style; label: string; rule: string }[] = [
  {
    id: 'structured',
    label: '结构化',
    rule: '按需补全结构：要做什么（目标）、已知背景、具体要求与约束、交付形式和完成标准。草稿很短很明确时只做轻量润色，不硬套结构。长度不超过原文的 3 倍。',
  },
  {
    id: 'concise',
    label: '精简',
    rule: '只消除歧义、补上缺失的关键约束，不加小标题和列表结构，保持一两句话的形态。长度不超过原文的 1.5 倍。',
  },
  {
    id: 'technical',
    label: '技术',
    rule: '写成工程任务：点明涉及的文件/模块/命令（只用草稿和对话里出现过的），说明边界（哪些不要动）、验收方式（怎么算做完、怎么验证）。长度不超过原文的 3 倍。',
  },
  {
    id: 'creative',
    label: '内容创作',
    rule: '写成内容创作任务：点明发布平台、目标读者、口吻、篇幅、素材来源；要求保留作者本人的观点和经历，区分实测与推测，不编造数据和背书。长度不超过原文的 3 倍。',
  },
]

const EXPERT_RULE =
  '先判断这个任务属于哪个专业领域（例如产品经理、前端工程、短视频编导、电商视觉、职教课程设计、商务沟通、数据分析），再以该领域资深从业者下任务单的方式改写：开头用一句"请以资深××的专业标准完成"点明角色；补上这个领域的行家一定会交代、外行常漏掉的关键要素（只列要素名和草稿/对话里已有的信息，没有的不要编）。'
const EXPERT_SUGGEST = '先判断任务所属的专业领域，优先建议该领域行家在这个节点会做的下一步（例如验证、对照验收标准、排查风险、复盘沉淀），而不是泛泛的"继续"。'
const PANE = 'subagents'
const PLAYBOOK_PANE = 'playbooks'
// 自己攒的招式放这里（相对用户主目录）；不放插件目录里，重装插件不会丢
const OWN_DIR = '.claude/cc-playbooks'
// 正文超过这个长度的招式是"整段用"的（完整的角色提示词之类）：不参与自动匹配，只能在面板里点名，原样放进输入框
const AUTO_MAX_BODY = 1500
// 一次增强最多带这么多字的招式正文；库攒得很大时，超出的不参与自动匹配（自己攒的优先）
const CATALOG_BUDGET = 16_000
// 面板里每一招的快捷键，按顺序发
const PICK_KEYS = '123456789abcdefghijklmnopqrstuvwxyz'

const ENHANCE_MARK = /\s*\+\+\s*$/
// 草稿末尾 ++招式名：点名用这一招。名字对不上任何招式时不算标记，照常发送（比如 "学 c++ 入门"）
const NAMED_MARK = /\s*\+\+\s*([^\s+]{1,16})\s*$/
// 草稿不超过这个字数时，默认风格自动降为精简
const SHORT_DRAFT = 20
// 增强最多等这么久；Sonnet 写满 1500 token 通常 20～30 秒，留一倍余量
const ENHANCE_TIMEOUT_MS = 60_000
// 正在进行的那次增强；「取消」按钮通过它中止。放在模块级是因为按钮的处理器和发起增强的处理器不是同一个
let enhancing: AbortController | null = null
const STORE_KEY = 'prefs'

// pick：这次怎么用招式库。off 不用；auto 让模型自己挑；其余是用户点名的招式名
const enhanceSystem = (rule: string, expert = false, pick: 'off' | 'auto' | (string & {}) = 'off') => `你是提示词优化助手。用户会给你一段准备发给 Claude Code（能读写文件、运行命令、调研和写作的 AI 工作搭档）的草稿，把它改写成更清晰、可直接执行的指令。
规则：
- 保留原意、语言和口吻；不添加草稿和对话里都没有的事实、数字、文件名、客户名。
- ${rule}${expert ? `\n- ${EXPERT_RULE}` : ''}
- 你会看到"最近对话"作为背景：草稿里的"这个/这些/它/刚才那个"能从对话里确定指什么，就直接写明，不要再问。对话里"动作"一行列的是助手真实读写过的文件、跑过的命令，草稿说"那个文件/刚改的/刚才跑的"时直接点名。
- 你可能看到"项目规则"（仓库 CLAUDE.md 的开头）：改写后的指令不要和它冲突，但不要把规则原文抄进指令。
- 只有对话也回答不了、并且会实质影响结果的缺口，才用【待补充：…】标出，最多 2 处；做事方式（先确认还是直接做、优先级）不算缺口，不要标。${
  pick === 'off'
    ? ''
    : `\n- ${
        pick === 'auto'
          ? '你会看到"招式库"：用户攒下的好提示词，每条有"何时用"和正文。先判断草稿属于哪类任务，挑出真正对得上的招式，最多 2 条；都对不上就不用，不要硬套。闲聊、简单问答、一句话就能说清的小改动不用招式。'
          : `用户点名要用招式「${pick}」（正文在"招式库"里）：必须按它来改写。`
      }
- 用招式时：把它的做法融进改写后的指令，用草稿和对话里的具体信息替换招式里的【】；替换不了、又会影响结果的，留成【待补充：…】（这种不受"最多 2 处"限制）。招式里的硬要求（先做什么、不许做什么、怎么交付、怎么验证）要保留，和这次任务无关的部分删掉，不要整段照抄。用了招式，长度以把它交代清楚为准，不受上面的倍数限制，也不必再加"请以资深××"的角色句。
- 输出格式：第一行写"招式：名称"（用了两条就用顿号隔开，没用写"招式：无"），空一行，再写改写后的提示词。`
}
- 不写客套话。${pick === 'off' ? '只输出改写后的提示词本身' : '除了第一行的招式标记，只输出改写后的提示词本身'}，不加解释、不加引号。`

const SUGGEST_SYSTEM = `根据用户上一条请求和 AI 助手的回复，预测用户最可能发出的下一条指令。
要求：一句中文，不超过 30 个字，用用户自己的口吻写成祈使句，具体、可直接发送。
如果助手在等用户确认或回答问题，就写出最合理的确认或回答。
只输出这句话，不加引号和解释。`
// 到了该用某一招的节点，在"下一步"里点名提醒：好提示词想不起来的时候，由它来想
const suggestPlaybooks = (list: readonly Playbook[]) =>
  `用户攒了一批"招式"（好用的提示词）。如果现在这个节点正好该用其中一个（例如功能刚做完适合对抗式审查，同一个问题修了又坏适合第一性原理），就把建议写成点名这个招式的一句话，如"用对抗式审查过一遍刚才的改动"；不合适就照常建议，不要硬凑。\n招式：\n${list.map(p => `- ${p.name}：${p.when}`).join('\n')}`

// 按显示宽度截断：中日韩字符占两格
const clipW = (s: string, max: number) => {
  let w = 0
  let out = ''
  for (const ch of s) {
    w += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1
    if (w > max) return out + '…'
    out += ch
  }
  return out
}
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s)
const labelOf = <T,>(list: readonly { id: T; label: string }[], id: T) => list.find(x => x.id === id)?.label ?? String(id)
const nextOf = <T,>(list: readonly { id: T }[], id: T): T => {
  const i = list.findIndex(x => x.id === id)
  return (list[(i + 1) % list.length] ?? list[0]!).id
}

// 一步工具调用压成一行：工具名 + 最能说明它在干什么的那个参数
function describeStep(e: { tool: string } & Record<string, unknown>) {
  const detail = e.description ?? e.command ?? e.file_path ?? e.pattern ?? e.query ?? e.url ?? e.prompt ?? ''
  return `${e.tool} ${clip(String(detail).replace(/\s+/g, ' '), 70)}`.trim()
}

async function trackStep($: EngineInterface, agentId: string, step: string, brief: (description: string) => string | null) {
  const now = await $.clock.now()
  const known = (await read($, agents)).some(a => a.id === agentId)
  // 第一次见到这个子代理时才去问引擎它的类型和描述
  const info = known ? undefined : (await $.agent.list()).find(a => a.id === agentId)
  const fresh: AgentTrack = {
    id: agentId,
    type: info?.type ?? 'agent',
    description: info?.description ?? agentId,
    isDone: false,
    brief: info ? brief(info.description) : null,
    steps: 0,
    recent: [],
    answer: null,
    startedAt: now,
    endedAt: null,
  }
  await update($, agents, list => {
    const base = list.some(a => a.id === agentId) ? list : [...list, fresh].slice(-20)
    return base.map(a => (a.id === agentId ? { ...a, steps: a.steps + 1, recent: [...a.recent, step].slice(-8) } : a))
  })
}

async function finishAgent($: EngineInterface, agentId: string, answer: string) {
  const now = await $.clock.now()
  await update($, agents, list => list.map(a => (a.id === agentId ? { ...a, isDone: true, endedAt: now, answer: clip(answer.trim(), 3000) } : a)))
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s >= 60 ? `${Math.floor(s / 60)}分${s % 60}秒` : `${s}秒`
}

async function setPrefs($: EngineInterface, patch: Partial<Prefs>) {
  const p = { ...(await read($, prefs)), ...patch }
  await update($, prefs, () => p)
  // 风格和开关跨会话记住
  await $.store.set(STORE_KEY, { style: p.style, suggest: p.suggest, expert: p.expert, playbook: p.playbook })
}

// ---------- 招式库 ----------
// 一招一个 .md：开头 --- 包着的几行（名称、何时用、别名、出处），后面是正文。没有"何时用"或正文的不算招式
function parsePlaybook(raw: string, fileName: string, isOwn: boolean): Playbook | null {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?([\s\S]*)$/.exec(raw)
  if (!m) return null
  const meta: Record<string, string> = {}
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = /^([^:：]+)[:：]\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]!.trim()] = kv[2]!.trim()
  }
  const body = (m[2] ?? '').trim()
  const when = meta['何时用'] ?? ''
  if (!when || !body) return null
  const aliases = (meta['别名'] ?? '').split(/[,，、]/).map(a => a.trim()).filter(Boolean)
  return { name: meta['名称'] || fileName.replace(/\.md$/i, ''), when, aliases, body, isOwn }
}

const isWhole = (p: Playbook) => p.body.length > AUTO_MAX_BODY

async function ownDir($: EngineInterface) {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  return home ? `${home.replace(/\\/g, '/').replace(/\/$/, '')}/${OWN_DIR}` : null
}

// 每次用之前重读：中途新存的招式马上能用。自己攒的排前面；和自带的重名时用自己的
async function loadPlaybooks($: EngineInterface): Promise<Playbook[]> {
  const own = await ownDir($)
  const dirs: [string, boolean][] = [[`${$.plugin.root}/playbooks`, false]]
  if (own) dirs.push([own, true])
  const byName = new Map<string, Playbook>()
  const bad: string[] = []
  for (const [dir, isOwn] of dirs) {
    let names: string[]
    try {
      names = (await $.fs.list(dir)).filter(f => f.kind !== 'dir' && /\.md$/i.test(f.name)).map(f => f.name).sort()
    } catch {
      continue // 目录还没建（没攒过招式）是正常情况
    }
    const read1 = async (name: string) => {
      try {
        return parsePlaybook(await $.fs.read(`${dir}/${name}`), name, isOwn)
      } catch {
        return null
      }
    }
    const parsed = await Promise.all(names.map(read1))
    parsed.forEach((pb, i) => {
      if (pb) byName.set(pb.name, pb)
      else if (!names[i]!.startsWith('_')) bad.push(names[i]!) // 下划线开头的是说明文件，不报
    })
  }
  const all = [...byName.values()]
  const list = [...all.filter(p => p.isOwn), ...all.filter(p => !p.isOwn)]
  await update($, playbooks, () => list)
  await update($, skipped, () => bad)
  return list
}

// 招式库读不到，不该拖垮增强和开会话：退回不带招式的做法，把原因带出去说明
async function tryLoadPlaybooks($: EngineInterface) {
  try {
    return { list: await loadPlaybooks($), error: '' }
  } catch (err) {
    return { list: [] as Playbook[], error: err instanceof Error ? err.message : String(err) }
  }
}

// ++招式名 里的名字不用打全：全名、名字的一部分、别名都认
const findPlaybook = (list: readonly Playbook[], word: string) => {
  const w = word.toLowerCase()
  return list.find(p => p.name === word) ?? list.find(p => p.name.includes(word) || p.aliases.some(a => a.toLowerCase() === w)) ?? null
}

const playbookBlock = (p: Playbook) => `### ${p.name}\n何时用：${p.when}\n${p.body}`

// 交给模型挑的招式清单。left：库太大没放进去的条数
function catalogOf(list: readonly Playbook[]) {
  const parts: string[] = []
  const names: string[] = []
  let used = 0
  let left = 0
  for (const p of list) {
    if (isWhole(p)) continue
    const block = playbookBlock(p)
    if (used + block.length > CATALOG_BUDGET) {
      left++
      continue
    }
    parts.push(block)
    names.push(p.name)
    used += block.length
  }
  return { text: parts.join('\n\n'), names, left }
}

// 模型回答的第一行是"招式：甲、乙"，拆出用了哪些招式和正文；没按格式写就整段当正文
function splitPicked(raw: string, names: readonly string[]) {
  const m = /^\s*招式[:：][ \t]*([^\n]*)(\n|$)/.exec(raw)
  if (!m) return { used: [] as string[], text: raw.trim() }
  const used = (m[1] ?? '').split(/[、,，\s]+/).filter(n => names.includes(n))
  return { used, text: raw.slice(m[0].length).trim() }
}

// 背景材料：最近对话 + 这几轮助手真实做过的事 + 项目规则。返回正文和参考范围（显示给用户，让他知道增强依据了什么）
type Context = { text: string; turns: number; files: number; hasRules: boolean }

// 工具调用压成"动作"短语：只保留能让改写点名的信息（文件路径、命令、派单描述）
function describeUse(u: { tool: string; input: Record<string, unknown> }): { verb: string; what: string } | null {
  const i = u.input
  const file = typeof i.file_path === 'string' ? i.file_path : typeof i.path === 'string' ? i.path : ''
  switch (u.tool) {
    case 'Read':
      return file ? { verb: '读', what: file } : null
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return file ? { verb: '改', what: file } : null
    case 'Bash':
    case 'PowerShell':
      return { verb: '跑', what: String(i.description ?? i.command ?? '') }
    case 'Agent':
    case 'Task':
      return { verb: '派子代理', what: String(i.description ?? '') }
    case 'Grep':
    case 'Glob':
      return { verb: '搜', what: String(i.pattern ?? '') }
    default:
      return null
  }
}

async function recentContext($: EngineInterface): Promise<Context> {
  const all = await $.session.messages()
  const files = new Set<string>()
  const lines: string[] = []
  const recent = Array.isArray(all) ? all.filter(m => m.text?.trim() || m.toolUses?.length).slice(-10) : []
  for (const m of recent) {
    if (m.text?.trim()) lines.push(`${m.role === 'user' ? '用户' : '助手'}：${clip(m.text.trim(), 600)}`)
    // 同一条消息里的动作按动词归并：读 a、b；改 c；跑 xxx
    const byVerb = new Map<string, string[]>()
    for (const u of m.toolUses ?? []) {
      const d = describeUse(u)
      if (!d || !d.what) continue
      if (d.verb === '读' || d.verb === '改') files.add(d.what)
      const list = byVerb.get(d.verb) ?? []
      if (!list.includes(d.what)) list.push(d.what)
      byVerb.set(d.verb, list)
    }
    if (byVerb.size) {
      const acts = [...byVerb].map(([verb, what]) => `${verb} ${what.slice(0, 6).map(w => clip(w.replace(/\s+/g, ' '), 80)).join('、')}${what.length > 6 ? ` 等 ${what.length} 项` : ''}`)
      lines.push(`  动作：${acts.join('；')}`)
    }
  }
  // 项目规则只取开头：够看出项目是什么、有哪些硬约束；读不到（没有这个文件）就不带
  let rules = ''
  try {
    const raw = await $.fs.read('CLAUDE.md')
    if (typeof raw === 'string') rules = clip(raw.trim(), 1500)
  } catch {
    rules = ''
  }
  const parts: string[] = []
  if (rules) parts.push(`项目规则（仓库 CLAUDE.md 开头，改写要遵守、不要抄入）：\n${rules}`)
  if (lines.length) parts.push(`最近对话（仅作背景，不要改写它）：\n${lines.join('\n')}`)
  return { text: parts.join('\n\n'), turns: recent.length, files: files.size, hasRules: Boolean(rules) }
}

// 参考范围的一句话，显示在栏里
const describeContext = (c: Context) => {
  const bits: string[] = []
  if (c.turns) bits.push(`最近 ${c.turns} 条对话`)
  if (c.files) bits.push(`${c.files} 个文件`)
  if (c.hasRules) bits.push('项目规则')
  return bits.length ? `参考了${bits.join('、')}` : '没有可参考的对话和项目规则'
}

// from：按钮点的，还是草稿末尾 ++ 回车触发的。++ 是把提交拦下来的，输入框可能已清空，失败时要把原稿放回去
// forced：用户点名的招式（面板里点的，或 ++招式名）；不给就按设置自动挑
async function enhance($: EngineInterface, draft: string, from: 'button' | 'mark' = 'button', forced: Playbook | null = null) {
  const text = draft.replace(ENHANCE_MARK, '').trim()
  if (!text) {
    $.ui.toast('先在输入框写个草稿，再点增强')
    return
  }
  // 已有一次在跑就不再发第二次，否则「取消」不知道该停哪个，撤销也会存错原稿
  if ((await read($, busy)) === 'enhancing') {
    $.ui.toast('正在增强，等它完成或点取消')
    return
  }
  const stop = new AbortController()
  enhancing = stop
  await update($, busy, () => 'enhancing')
  await update($, note, () => null)
  const restore = async () => {
    if (from !== 'mark') return
    if (!(await $.prompt.read()).text.trim()) await $.prompt.fill({ text, mode: 'replace' })
  }
  try {
    const { style, expert, playbook } = await read($, prefs)
    // 默认风格下，很短的草稿不套结构骨架，按精简处理，免得一句话被撑成一页
    const effective: Style = style === 'structured' && text.length <= SHORT_DRAFT ? 'concise' : style
    const rule = STYLES.find(s => s.id === effective)?.rule ?? STYLES[0]!.rule
    const context = await recentContext($)
    // 点名的只带那一招；自动的带上整个清单让模型挑；关了或库是空的就和以前一样
    const lib = !forced && playbook ? await tryLoadPlaybooks($) : null
    const catalog = forced ? { text: playbookBlock(forced), names: [forced.name], left: 0 } : lib ? catalogOf(lib.list) : null
    const pick = forced ? forced.name : catalog?.names.length ? 'auto' : 'off'
    const r = await $.model.complete(
      {
        model: 'sonnet',
        system: enhanceSystem(rule, expert, pick),
        prompt: `${context.text ? `${context.text}\n\n` : ''}${pick !== 'off' && catalog ? `招式库：\n${catalog.text}\n\n` : ''}草稿：\n${text}`,
        maxTokens: 2000,
        timeoutMs: ENHANCE_TIMEOUT_MS,
      },
      { signal: stop.signal },
    )
    // 用户已取消：哪怕模型恰好在这一刻返回了，也不往输入框里填
    if (stop.signal.aborted) {
      await update($, note, () => '已取消，原稿未改动')
      await restore()
      return
    }
    if (!r.isAnswered) {
      // 失败要说出来，原稿留在输入框不动
      const why = r.reason === 'aborted' ? `增强超时（${ENHANCE_TIMEOUT_MS / 1000} 秒）` : `增强失败（${r.reason}）`
      await update($, note, () => `${why}，原稿未改动`)
      await restore()
      return
    }
    const picked = pick === 'off' ? { used: [] as string[], text: r.text.trim() } : splitPicked(r.text, catalog!.names)
    const used = forced ? [forced.name] : picked.used
    if (!picked.text) {
      await update($, note, () => '增强没有返回内容，原稿未改动')
      await restore()
      return
    }
    await update($, undo, () => text)
    const filled = await $.prompt.fill({ text: picked.text, mode: 'replace' })
    // 用了招式就把招式名说在最前面：这是用户最想知道的依据
    const how = [
      used.length ? `用了招式：${used.join('、')}` : effective !== style ? '草稿短，按精简处理' : '',
      describeContext(context),
      catalog?.left ? `招式库太大，${catalog.left} 条没参与自动匹配` : '',
      lib?.error ? `招式库没读到（${clip(lib.error, 60)}），这次没用招式` : '',
    ].filter(Boolean).join('，')
    await update($, note, () => (filled.isFilled ? `已增强（${how}），检查后回车；不满意按撤销` : '输入框暂时不可写，稍后再试'))
  } finally {
    if (enhancing === stop) enhancing = null
    await update($, busy, () => null)
  }
}

// 面板里点了某一招。有草稿：按这招改写草稿。没草稿，或这招是整段用的：把正文原样放进输入框，自己填【】
async function usePlaybook($: EngineInterface, pb: Playbook) {
  await $.ui.close({ id: PLAYBOOK_PANE })
  const draft = (await $.prompt.read()).text.replace(ENHANCE_MARK, '').trim()
  if (draft && !isWhole(pb)) return enhance($, draft, 'button', pb)
  const filled = await $.prompt.fill({ text: draft ? `${pb.body}\n\n我的情况：${draft}` : pb.body, mode: 'replace' })
  if (!filled.isFilled) {
    await update($, note, () => '输入框暂时不可写，稍后再试')
    return
  }
  await update($, undo, () => draft || null)
  await update($, note, () => `已放入招式「${pb.name}」，把【】换成你的情况后回车${draft ? '；不满意按撤销' : ''}`)
}

async function openPlaybooks($: EngineInterface) {
  await loadPlaybooks($)
  return $.ui.open({ id: PLAYBOOK_PANE, title: '招式库', focus: true, closeOnEscape: true })
}

export const register: Register = on => {
  let lastPrompt = ''
  // 主对话派单时记下任务原文，按描述对上之后出现的子代理
  const briefs = new Map<string, string>()

  on('session.start', async ($, e, next) => {
    const saved = (await $.store.get(STORE_KEY)) as Partial<Prefs> | undefined
    if (saved && typeof saved === 'object') {
      const style = STYLES.some(s => s.id === saved.style) ? saved.style! : 'structured'
      await update($, prefs, p => ({ ...p, style, suggest: saved.suggest !== false, expert: saved.expert !== false, playbook: saved.playbook !== false }))
    }
    await $.command.register({ name: 'subagents', description: '打开子代理面板：派单原文、最近动作、回报' })
    await $.command.register({ name: 'playbooks', description: '打开招式库：攒下的好提示词，点一招用到当前草稿上' })
    await tryLoadPlaybooks($)
    return next(e)
  })

  on('command.run', { command: 'playbooks' }, async $ => {
    const opened = await openPlaybooks($)
    return { text: opened.isPlaced ? '招式库已打开。' : '招式库面板暂时放不下，把窗口拉宽一些再试。' }
  })

  on('command.run', { command: 'subagents' }, async $ => {
    await $.ui.open({ id: PANE, title: '子代理' })
    return { text: '子代理面板已打开。' }
  })

  on('tool.call', async ($, e, next) => {
    const call = e as unknown as { tool: string; agentId?: string } & Record<string, unknown>
    if (call.agentId !== undefined) {
      await trackStep($, call.agentId, describeStep(call), d => briefs.get(d) ?? null)
    } else if (call.tool === 'Agent' || call.tool === 'Task') {
      briefs.set(String(call.description ?? ''), String(call.prompt ?? ''))
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // 只拦截本人在输入框里打的 ++，插件自己发出的提示不处理
    if (e.origin?.kind === 'composer') {
      if (ENHANCE_MARK.test(e.text) && e.text.replace(ENHANCE_MARK, '').trim()) {
        void enhance($, e.text, 'mark')
        return { drop: '✨ 正在增强提示词，完成后会放回输入框' }
      }
      const named = NAMED_MARK.exec(e.text)
      const body = named ? e.text.slice(0, named.index).trim() : ''
      const pb = named && body ? findPlaybook(await read($, playbooks), named[1]!) : null
      if (pb && !isWhole(pb)) {
        void enhance($, body, 'mark', pb)
        return { drop: `✨ 正在按招式「${pb.name}」增强，完成后会放回输入框` }
      }
    }
    lastPrompt = e.text
    await update($, suggestion, () => null)
    await update($, note, () => null)
    await update($, undo, () => null)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // 只给主会话出建议；子代理、被打断、没有文字回复的轮次跳过
    if (e.agentId) {
      await finishAgent($, e.agentId, e.answer ?? '')
      return result
    }
    if (e.isAborted || !e.answer?.trim() || !lastPrompt) return result
    const { suggest, expert, playbook } = await read($, prefs)
    if (!suggest) return result
    // 只提醒能直接融进一句话的招式；整段用的那种要去面板里拿
    const moves = playbook ? (await read($, playbooks)).filter(p => !isWhole(p)).slice(0, 40) : []
    void (async () => {
      await update($, busy, () => 'suggesting')
      try {
        const r = await $.model.complete({
          model: 'haiku',
          system: [SUGGEST_SYSTEM, expert ? EXPERT_SUGGEST : '', moves.length ? suggestPlaybooks(moves) : ''].filter(Boolean).join('\n'),
          prompt: `用户上一条请求：\n${clip(lastPrompt, 1500)}\n\n助手的回复：\n${clip(e.answer, 4000)}`,
          maxTokens: 100,
        })
        if (r.isAnswered) {
          const line = (r.text.trim().split('\n')[0] ?? '').replace(/^["“「]|["”」]$/g, '')
          // 建议里点了某一招的名：末尾带上 ++招式名，Tab 采用后回车会先按这招展开成完整提示词，再回车才发送
          const hit = moves.find(p => line.includes(p.name))
          const s = hit ? `${line} ++${hit.name}` : line
          await update($, suggestion, () => s)
          void $.prompt.suggest({ text: s })
        }
      } finally {
        await update($, busy, () => null)
      }
    })()
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const state = await read($, busy)
    if (e.props.hasSurvey || e.props.view?.agentId) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const tracks = await read($, agents)
    const running = tracks.filter(a => !a.isDone)
    const now = tracks.length ? await $.clock.now() : 0
    const cols = e.props.bodyColumns ?? 100
    // 配色：灰阶为主；青色 = 正在运行，黄色 = 等待中，高亮按钮 = 偏离默认的设置。不用表情符号做图标（两个系统上宽度不一致），只保留 ✨ 作为「增强」的标记。
    const agentRows = tracks.length ? (
      <Box flexDirection="column">
        {running.slice(-3).map(a => (
          <Text>
            <Text color="cyan">●</Text> {a.type} <Text dimColor>{clipW(`${a.description} · ${a.recent.at(-1) ?? '启动中'}`, Math.max(20, cols - a.type.length - 24))} · {a.steps} 步 · {mmss(now - a.startedAt)}</Text>
          </Text>
        ))}
        <Box gap={1}>
          <Button key="agents" label={`子代理 ${running.length} 在跑 / 共 ${tracks.length}`} hotkey="a" dimColor={running.length === 0} onPress={() => $.ui.open({ id: PANE, title: '子代理' })} />
        </Box>
      </Box>
    ) : null

    // 主对话在干活时只留子代理这几行，不挡输出
    if (e.props.isWorking && state !== 'enhancing') return agentRows ?? next(e)

    const p = await read($, prefs)
    const s = p.suggest ? await read($, suggestion) : null
    const u = await read($, undo)
    const n = await read($, note)
    const open = await read($, isOpen)

    const status =
      state === 'enhancing' ? (
        <Text color="yellow">✨ 正在增强…<Text dimColor>（最多 {ENHANCE_TIMEOUT_MS / 1000} 秒，可点取消）</Text></Text>
      ) : s ? (
        <Text>
          <Text dimColor>下一步 </Text>
          {clipW(s, Math.max(20, cols - 20))}
          <Text dimColor> · Tab 采用</Text>
        </Text>
      ) : n ? (
        <Text dimColor>{n}</Text>
      ) : null

    return (
      <Box flexDirection="column">
        {agentRows}
        {status ? <Box>{status}</Box> : null}
        <Box gap={1}>
          {state === 'enhancing' ? (
            // 快捷键不用 e：增强中误按两下不该变成取消
            <Button key="cancel" label="取消" hotkey="c" onPress={() => enhancing?.abort()} />
          ) : (
            <Button key="enhance" label="✨ 增强" hotkey="e" onPress={async () => enhance($, (await $.prompt.read()).text)} />
          )}
          {u ? (
            <Button
              key="undo"
              label="撤销"
              hotkey="u"
              onPress={async () => {
                await $.prompt.fill({ text: u, mode: 'replace' })
                await update($, undo, () => null)
                await update($, note, () => '已恢复原稿')
              }}
            />
          ) : null}
          <Button key="playbooks" label="招式库" hotkey="k" dimColor onPress={() => openPlaybooks($)} />
          <Button key="more" label={open ? '收起' : '设置'} hotkey="o" dimColor onPress={() => update($, isOpen, v => !v)} />
        </Box>
        {open ? (
          <Box gap={1}>
            <Text dimColor>增强</Text>
            <Button key="style" label={`风格 ${labelOf(STYLES, p.style)}`} hotkey="s" dimColor onPress={() => setPrefs($, { style: nextOf(STYLES, p.style) })} />
            <Button key="expert" label={`专家 ${p.expert ? '开' : '关'}`} hotkey="x" dimColor onPress={() => setPrefs($, { expert: !p.expert })} />
            <Button key="playbook" label={`招式 ${p.playbook ? '自动' : '关'}`} hotkey="z" dimColor onPress={() => setPrefs($, { playbook: !p.playbook })} />
            <Text dimColor>建议</Text>
            <Button key="suggest" label={p.suggest ? '开' : '关'} hotkey="n" dimColor onPress={() => setPrefs($, { suggest: !p.suggest })} />
          </Box>
        ) : null}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PLAYBOOK_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const list = await read($, playbooks)
    const bad = await read($, skipped)
    const cols = Math.max(30, e.props.bodyColumns ?? 80)
    const own = list.filter(p => p.isOwn).length
    const row = (p: Playbook, i: number) => (
      <Button key={`pick-${p.name}`} hotkey={PICK_KEYS[i]} plain onPress={() => usePlaybook($, p)}>
        {p.name} <Text dimColor>{clipW(`${isWhole(p) ? '整段用 · ' : ''}${p.when}`, Math.max(10, cols - p.name.length * 2 - 6))}</Text>
      </Button>
    )

    return (
      <Box flexDirection="column">
        <Text dimColor>按前面的键或点一下。输入框有草稿：按这一招改写草稿；输入框是空的：把这一招放进去，自己填【】。Esc 关闭。</Text>
        {list.length === 0 ? <Text dimColor>招式库是空的。</Text> : null}
        {own ? <Text dimColor>我攒的</Text> : null}
        {list.slice(0, own).map((p, i) => row(p, i))}
        {list.length > own ? <Text dimColor>自带的</Text> : null}
        {list.slice(own).map((p, i) => row(p, own + i))}
        <Text dimColor>存新招式：对 Claude 说"把这条存进招式库"，或在 ~/{OWN_DIR}/ 里放一个 .md（开头写 名称、何时用，后面是正文）。</Text>
        {bad.length ? <Text color="yellow">没读进来（缺"何时用"或正文）：{bad.join('、')}</Text> : null}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const tracks = await read($, agents)
    const now = await $.clock.now()

    return (
      <Box flexDirection="column">
        {tracks.length === 0 ? <Text dimColor>本会话还没有子代理。派出后这里会显示：派单原文、最近动作、回报。</Text> : null}
        {[...tracks].reverse().map(a => (
          <Box flexDirection="column" marginBottom={1}>
            <Text>
              <Text color={a.isDone ? 'green' : 'cyan'}>
                {a.isDone ? '✓' : '●'} {a.type}
              </Text>{' '}
              {a.description}
              <Text dimColor>
                {' '}· {a.steps} 步 · {mmss((a.endedAt ?? now) - a.startedAt)}
              </Text>
            </Text>
            <Text dimColor>派单：{a.brief ? clip(a.brief.replace(/\s+/g, ' '), 400) : '（没截到派单原文）'}</Text>
            {a.recent.map(step => (
              <Text dimColor>  · {step}</Text>
            ))}
            {a.answer !== null ? <Text>回报：{clip(a.answer, 1200) || '（空）'}</Text> : null}
          </Box>
        ))}
      </Box>
    )
  })
}
