// 输入框上方的助手栏：
// 1. 「✨ 增强」改写草稿，写法按草稿是代码、内容、方案还是提问自动定（可选，不点就不发生），会参考最近对话、这几轮读写过的文件和命令、项目 CLAUDE.md 开头，原稿可撤销；栏里写明参考了什么；
//    进行中可点「取消」，超过 60 秒自动放弃，两种情况原稿都不动；
//    键盘党：草稿末尾加 ++ 再回车，不发送，改为增强后放回输入框；不满意，末尾加 -- 再回车换回原稿；
//    改写是边生成边写进输入框的，不用干等；结果同时钉在输入框下面那一行（改写长了助手栏会被挤掉，那一行不会）；
// 2. 每轮结束后预测"下一步"，作为栏内提示和输入框灰字建议（Tab 采用），可关；
// 3. 招式库：一招一个 .md 文件的好提示词（自带的在插件 playbooks/，自己攒的在 ~/.claude/cc-playbooks/）。
//    增强时自动挑对得上的招式融进草稿；「招式库」面板里可以点名用某一招；草稿末尾 ++招式名 回车也行，++? 回车打开面板挑；
//    "下一步"建议在合适的节点会提醒用哪一招。解决的是"好提示词到用的时候想不起来"；
// 4. 子代理可见：栏里实时显示每个子代理正在做的那一步，「子代理」面板里看派单原文、最近动作和回报。
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentTrack, Busy, Playbook, Prefs, Wrap, WrapFile } from '../types'

const suggestion = atom({ plugin: 'cc-copilot', key: 'suggestion' } as const, null as string | null)
const busy = atom({ plugin: 'cc-copilot', key: 'busy' } as const, null as Busy)
const undo = atom({ plugin: 'cc-copilot', key: 'undo' } as const, null as string | null)
const note = atom({ plugin: 'cc-copilot', key: 'note' } as const, null as string | null)
const prefs = atom({ plugin: 'cc-copilot', key: 'prefs' } as const, { suggest: true, playbook: true } as Prefs)
const isOpen = atom({ plugin: 'cc-copilot', key: 'isOpen' } as const, false)
const agents = atom({ plugin: 'cc-copilot', key: 'agents' } as const, [] as AgentTrack[])
const playbooks = atom({ plugin: 'cc-copilot', key: 'playbooks' } as const, [] as Playbook[])
// 招式库目录里格式不对、没读进来的文件名；面板里说出来，免得存了一招却不知道它没生效
const skipped = atom({ plugin: 'cc-copilot', key: 'skipped' } as const, [] as string[])
// 备好了但没写进输入框的增强稿：增强期间用户自己改了输入框，不能拿结果去盖他新打的字
const ready = atom({ plugin: 'cc-copilot', key: 'ready' } as const, null as string | null)
// "下一步"有没有真的显示成输入框里的灰字；没显示就不提示 Tab
const tabOk = atom({ plugin: 'cc-copilot', key: 'tabOk' } as const, true)
const wrap = atom({ plugin: 'cc-copilot', key: 'wrap' } as const, null as Wrap | null)

// 怎么改写由草稿自己决定，不让用户选：以前有"风格"和"专家"两个开关，用户分不清作用，
// 拿同一批草稿实测，选哪个差别也不大
const AUTO_RULE = `先认出这件事最后要交的是什么，只按对应的那一类补要点；要点只用草稿和对话里有的信息，没有的不编：
  - 改代码、改配置、排查问题：涉及的文件/模块/命令，哪些不要动，怎么算做完、怎么验证。
  - 写文案、脚本、文章、海报：发布平台、给谁看、口吻、篇幅、素材来源；保留作者本人的观点和经历，区分实测与推测，不编数据和背书。
  - 做方案、调研、对比、分析：拿来做什么决定，范围，交付形式，完成标准。
  - 提问、讨论、要个判断、回答上一轮：只消除歧义，保持一两句话，不加小标题和列表。
- 这一行的内行一定会交代、外行常漏掉的要求，草稿或对话里有依据的就直接写进去；不写"请以资深××的标准"这类角色句，也不要说明你把它归成了哪一类。
- 长度跟着事情走：一两句能说清的就一两句，最长不超过原文的 3 倍。`
// 草稿很短时用这条，免得一句话被撑成一页
const SHORT_RULE = '只消除歧义、补上缺失的关键约束，不加小标题和列表结构，保持一两句话的形态。长度不超过原文的 1.5 倍。'
const PANE = 'subagents'
const PLAYBOOK_PANE = 'playbooks'
// 自己攒的招式放这里（相对用户主目录）；不放插件目录里，重装插件不会丢
const OWN_DIR = '.claude/cc-playbooks'
// "整段用"的招式（完整的角色提示词之类）不参与自动匹配，只能在面板里点名，原样放进输入框。
// 文件里写了"用法: 整段"的算，正文超过这个长度的也算
const AUTO_MAX_BODY = 1500
// 一次增强最多带这么多字的招式正文；库攒得很大时，超出的不参与自动匹配（自己攒的优先）
const CATALOG_BUDGET = 24_000
// 面板里自带招式的分组顺序
const GROUP_ORDER = ['推进', '写代码', '想清楚', '做内容', '把关']
// 面板里每一招的快捷键，按顺序发；发完了的只能点，或打 ++ 搜
const PICK_KEYS = '123456789abcdefghijklmnopqrstuvwxyz'

// 草稿末尾 ++ 回车 = 增强。++ 前面不能紧挨着英文字母或数字：c++、i++ 是正文，不是标记
const ENHANCE_MARK = /(?<![A-Za-z0-9_+])\s*\+\+\s*$/
// 增强完不满意：末尾加 -- 回车换回原稿（只在刚增强完、还没发送时有效）
const UNDO_MARK = /\s*--\s*$/
const UNDO_DELAY_MS = 120
// 草稿末尾 ++? ：不知道该用哪一招，打开招式库自己挑
const BROWSE_MARK = /(?<![A-Za-z0-9_+])\s*\+\+\s*[?？]\s*$/
// 改写每多出这么多字就往输入框里写一次：看得见它在写，又不至于每个字都刷一遍
const STREAM_STEP = 24
// 草稿末尾 ++招式名：点名用这一招（++ 和名字之间不留空格）。名字对不上任何招式时不算标记，照常发送
const NAMED_MARK = /(?<![A-Za-z0-9_+])\s*\+\+([^\s+]{1,24})\s*$/
// 草稿不超过这个字数时，按 SHORT_RULE 改写
const SHORT_DRAFT = 20
// 增强最多等这么久；Sonnet 写满 1500 token 通常 20～30 秒，留一倍余量
const ENHANCE_TIMEOUT_MS = 60_000
// 正在进行的那次增强；「取消」按钮通过它中止。放在模块级是因为按钮的处理器和发起增强的处理器不是同一个
let enhancing: AbortController | null = null
// ++? 打开招式库时暂存的草稿：输入框里有字面板就拿不到键盘（引擎的规矩），所以把草稿收起来、清空输入框。
// 选了一招就用它；没选就关掉面板时放回输入框
let parked: string | null = null
// 「用增强稿」换上之后，撤销该换回的原稿；null 表示换回按下按钮那一刻输入框里的内容
let readyOriginal: string | null = null
const STORE_KEY = 'prefs'

// pick：这次怎么用招式库。off 不用；auto 让模型自己挑；其余是用户点名的招式名
const enhanceSystem = (rule: string, pick: 'off' | 'auto' | (string & {}) = 'off') => {
  const forced = pick !== 'off' && pick !== 'auto'
  const mark = '- 输出格式：第一行只写"招式：名称"（只写一条；没用写"招式：无"），这一行不写别的；空一行，再写改写后的提示词。'
  const playbook = forced
    ? // 点名：用户已经选好了方法，要的是这一招原原本本用到这件事上，不是一句概括
      `- 用户点名要用招式「${pick}」（正文在"招式库"里）。输出就是这一招的正文套到这次的任务上：把【】换成草稿和对话里的具体信息；招式里的每一条要求、步骤和列表都保留，原来是列表的还写成列表，只删掉明显和这次任务不相干的条目；不要把它压缩成一两句概括，也不要因为草稿短就写短。
- 换不了、又会影响结果的【】，留成【待补充：…】，最多 3 处，能合并的合并成开头的一处；次要的缺口让 Claude 按常理自己定，不留空。
- 除了草稿和这一招里有的，不加别的任务和要求。篇幅跟着招式走，不要比招式正文长出一截。
${mark}`
    : pick === 'auto'
      ? `- 你会看到"招式库"：用户攒下的好提示词，每条有"何时用"、"常说"（用户要用它时会说的短话）和正文。用户说话常常很短，别因为草稿短就不用，也别只对字面：先接着"最近对话"想清楚他这句在说哪件事、想要什么结果，再看哪条的"何时用"对得上；字面像"常说"、放进上文意思却不同的，以上文为准。
- 这几种不用招式，照原意理顺就行：同意或拒绝、回编号、回答助手刚问的问题、只补一个事实或偏好、闲聊和简单问答、话里已经说清具体动作的（改哪几处、按定好的计划执行）、只改成品里的某一处（"换个男声""把这段放进那一页"）、只是打开某个文件。"做好先给我看，再发"说的是以后的事，按现在要做的那件判断，不算要发布。对得上才用，不要硬套。最多用一条，几条都沾边就选最贴他要的结果的。
- 用招式时：把它的做法融进改写后的指令，用草稿和对话里的具体信息替换招式里的【】；替换不了、又会影响结果的，留成【待补充：…】（用了招式时全文最多 3 处，尽量集中在开头；次要的缺口让 Claude 按常理自己定，不留空）。招式里的硬要求（先做什么、不许做什么、怎么交付、怎么验证）要保留，原来是列表的还写成列表；和这次任务无关的部分删掉。全文不超过 400 字。自动挑的招式只补做法，不替用户加动作：草稿没提的发布、发送、购买、删除、部署、多开 Agent，不因为招式而加进去；草稿是提问、评估、复盘的，只要结论和改法，不写成动手改；对话里说过"先别动手"、还没放开的，改写后照样写明。
- 没用招式时：${rule}
${mark}`
      : `- ${rule}`
  return `你是提示词优化助手。用户会给你一段准备发给 Claude Code（能读写文件、运行命令、调研和写作的 AI 工作搭档）的草稿，把它改写成更清晰、可直接执行的指令。
先判断草稿的意图：提问、要一个判断、讨论、检查、创作、让它动手做或改，还是对上一轮的简单回答。意图不能变：提问还是提问，评估还是评估，动手还是动手。
规则：
- 用户要的结果、划的范围、给的限制优先于一切。保留原意、语言和口吻；不添加草稿和对话里都没有的事实、数字、文件名、客户名，也不替用户加他没提的新任务。${
    forced ? '' : '\n- 草稿已经够清楚时，原样返回或只做很小的润色，不为了显得专业而加长。'
  }
- 你会看到"最近对话"作为背景：草稿里的"这个/这些/它/刚才那个"能从对话里确定指什么，就直接写明，不要再问。对话里"动作"一行列的是助手真实读写过的文件、跑过的命令，草稿说"那个文件/刚改的/刚才跑的"时直接点名。
- 你可能看到"项目规则"（仓库 CLAUDE.md 的开头）：改写后的指令不要和它冲突，但不要把规则原文抄进指令。${
    forced ? '' : '\n- 只有对话也回答不了、并且会实质影响结果的缺口，才用【待补充：…】标出，最多 2 处；做事方式（先确认还是直接做、优先级）不算缺口，不要标。'
  }
${playbook}
- 不写客套话。${pick === 'off' ? '只输出改写后的提示词本身' : '除了第一行的招式标记，只输出改写后的提示词本身'}，不加解释、不加引号、不用 \`\`\` 代码块包起来。`
}

const SUGGEST_SYSTEM = `根据用户上一条请求和 AI 助手的回复，预测用户最可能发出的下一条指令。
要求：一句中文，不超过 30 个字，用用户自己的口吻写成祈使句，具体、可直接发送。
如果助手在等用户确认或回答问题，就写出最合理的确认或回答。
否则优先写这一行的内行在这个节点会做的下一步（验证、对照验收标准、排查风险、复盘沉淀），不要泛泛的"继续"。
只输出这句话，不加引号和解释。`
// 到了该用某一招的节点，在"下一步"里点名提醒：好提示词想不起来的时候，由它来想
const suggestPlaybooks = (list: readonly Playbook[]) =>
  `用户攒了一批"招式"（好用的提示词）。如果现在这个节点正好该用其中一个（例如功能刚做完适合对抗式审查，同一个问题修了又坏适合第一性原理），就把建议写成点名这个招式的一句话，如"用对抗式审查过一遍刚才的改动"，并在第二行写"招式：名称"（只写下面清单里的名字）；不合适就只写一行建议，不要硬凑。\n招式：\n${list.map(p => `- ${p.name}：${p.when}`).join('\n')}`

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
const clipMiddle = (s: string, head: number, tail: number) => (s.length > head + tail ? `${s.slice(0, head)}…（中间略）…${s.slice(-tail)}` : s)
const widthOf = (s: string) => [...s].reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 2 : 1), 0)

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
  // 开关跨会话记住
  await $.store.set(STORE_KEY, { suggest: p.suggest, playbook: p.playbook })
}

// ---------- 招式库 ----------
// 一招一个 .md：开头 --- 包着的几行（名称、何时用、别名、出处），后面是正文。没有"何时用"或正文的不算招式
// 让 AI 代存时它常写成标准 YAML（值带引号、别名写成 [a, b]、--- 后面带空格），这些都认
// 只剥成对包住整个值的那一层；值里面自己还有引号的（「甲」对比「乙」）不动
const QUOTES: Record<string, string> = { '"': '"', "'": "'", '“': '”', '「': '」' }
const unquote = (v: string) => {
  const t = v.trim()
  const close = QUOTES[t[0] ?? '']
  const inner = close && t.length > 1 && t.endsWith(close) ? t.slice(1, -1) : null
  return inner !== null && !inner.includes(close!) && !inner.includes(t[0]!) ? inner.trim() : t
}
function parsePlaybook(raw: string, fileName: string, isOwn: boolean): Playbook | null {
  const m = /^﻿?\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(raw)
  if (!m) return null
  const meta: Record<string, string> = {}
  for (const line of (m[1] ?? '').split(/\r?\n/)) {
    const kv = /^([^:：]+)[:：]\s*(.*)$/.exec(line)
    if (kv) meta[kv[1]!.trim()] = unquote(kv[2]!)
  }
  const body = (m[2] ?? '').trim()
  const when = meta['何时用'] ?? ''
  if (!when || !body) return null
  const aliases = (meta['别名'] ?? '').replace(/^\[|\]$/g, '').split(/[,，、]/).map(unquote).filter(Boolean)
  // 写了"用法: 整段"，或者正文很长：这一招是拿来整段用的
  const isWhole = /整段/.test(meta['用法'] ?? '') || body.length > AUTO_MAX_BODY
  // 写了"用法: 点名"：要求很重的招式（比如"删掉一半代码"），只在用户点名时用，不让模型自己挑
  const isManual = /点名/.test(meta['用法'] ?? '')
  return { name: meta['名称'] || fileName.replace(/\.md$/i, ''), when, group: meta['分类'] ?? '', aliases, says: meta['常说'] ?? '', path: '', body, isOwn, isWhole, isManual }
}

const isWhole = (p: Playbook) => p.isWhole

async function ownDir($: EngineInterface) {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  return home ? `${home.replace(/\\/g, '/').replace(/\/$/, '')}/${OWN_DIR}` : null
}

// 每次用之前重读：中途新存的招式马上能用。自己攒的排前面；和自带的重名时用自己的
async function loadPlaybooks($: EngineInterface): Promise<Playbook[]> {
  const dirs: [string, boolean][] = [[`${$.plugin.root}/playbooks`, false]]
  const byName = new Map<string, Playbook>()
  const bad: string[] = []
  try {
    const own = await ownDir($)
    if (own) dirs.push([own, true])
  } catch (err) {
    // 找不到主目录：自己攒的读不了，自带的照常用
    bad.push(`自己攒的招式目录找不到（${clip(err instanceof Error ? err.message : String(err), 60)}）`)
  }
  const why = (err: unknown) => clip(err instanceof Error ? err.message : String(err), 60)
  for (const [dir, isOwn] of dirs) {
    let names: string[]
    try {
      // 目录还没建（没攒过招式）是正常情况；建了却读不了要说出来，不然攒了一堆招式一直没生效都不知道
      if (!(await $.fs.exists(dir))) continue
      // 下划线开头的文件不当招式：说明文件，或者暂时停用的招式
      names = (await $.fs.list(dir)).filter(f => f.kind !== 'dir' && /\.md$/i.test(f.name) && !f.name.startsWith('_')).map(f => f.name).sort()
    } catch (err) {
      bad.push(`${isOwn ? '自己攒的' : '自带的'}招式目录读不了（${why(err)}）`)
      continue
    }
    const parsed = await Promise.all(
      names.map(async name => {
        try {
          const pb = parsePlaybook(await $.fs.read(`${dir}/${name}`), name, isOwn)
          return pb ? { ...pb, path: `${dir}/${name}` } : `${name}（缺"何时用"或正文）`
        } catch (err) {
          return `${name}（读不了：${why(err)}）`
        }
      }),
    )
    for (const pb of parsed) {
      if (typeof pb === 'string') bad.push(pb)
      else byName.set(pb.name, pb)
    }
  }
  const all = [...byName.values()]
  // 自带的按分类排好，面板里同一类挨在一起；没见过的分类排在后面
  const rank = (p: Playbook) => (GROUP_ORDER.indexOf(p.group) + 1 || GROUP_ORDER.length + 1)
  const list = [...all.filter(p => p.isOwn), ...all.filter(p => !p.isOwn).sort((a, b) => rank(a) - rank(b))]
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

// ++招式名 里的名字不用打全。按把握从高到低认：全名 → 别名 → 名字的一部分 → 别名的一部分。
// 只打一部分时至少两个字，而且只对得上一招才算数；对得上好几招的放进 many，让用户自己挑
function findPlaybook(list: readonly Playbook[], word: string): { hit: Playbook | null; many: Playbook[] } {
  const w = word.toLowerCase()
  const exact = list.find(p => p.name.toLowerCase() === w) ?? list.find(p => p.aliases.some(a => a.toLowerCase() === w))
  if (exact) return { hit: exact, many: [] }
  if ([...word].length < 2) return { hit: null, many: [] }
  for (const part of [list.filter(p => p.name.toLowerCase().includes(w)), list.filter(p => p.aliases.some(a => a.toLowerCase().includes(w)))]) {
    if (part.length === 1) return { hit: part[0]!, many: [] }
    if (part.length > 1) return { hit: null, many: part }
  }
  return { hit: null, many: [] }
}

// 草稿末尾有没有点名招式。先按全名找（名字里可以有空格、可以很长），再按 ++词 找
function parseNamed(text: string, list: readonly Playbook[]) {
  const raw = text.trimEnd()
  // 名字后面顺手打的句号、逗号不算名字的一部分；但名字本身就以标点结尾的招式，要先按原样找一遍
  const bare = raw.replace(/[。.，,！!；;]+$/, '')
  const byLength = [...list].sort((a, b) => b.name.length - a.name.length)
  for (const t of raw === bare ? [raw] : [raw, bare]) {
    const lower = t.toLowerCase()
    for (const p of byLength) {
      const tail = `++${p.name.toLowerCase()}`
      if (!lower.endsWith(tail)) continue
      const body = t.slice(0, t.length - tail.length)
      if (!/[A-Za-z0-9_+]$/.test(body)) return { body: body.trim(), word: p.name, hit: p as Playbook | null, many: [] as Playbook[] }
    }
  }
  const m = NAMED_MARK.exec(bare)
  return m ? { body: bare.slice(0, m.index).trim(), word: m[1]!, ...findPlaybook(list, m[1]!) } : null
}

const playbookBlock = (p: Playbook) => `### ${p.name}\n何时用：${p.when}${p.says ? `\n常说：${p.says}` : ''}\n${p.body}`

// 交给模型挑的招式清单。left：库太大没放进去的条数
function catalogOf(list: readonly Playbook[]) {
  const parts: string[] = []
  const names: string[] = []
  let used = 0
  let left = 0
  for (const p of list) {
    if (isWhole(p) || p.isManual) continue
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

// 模型回答的第一行是"招式：甲、乙"，拆出用了哪些招式和正文。
// 整行都是招式名（或"无"）才算标记行。后面还跟着别的话，说明模型把正文写到这一行了：整段保留，宁可多出一行标记，也不吞正文
const NONE_WORDS = ['无', '不用', '没用', '未使用', '没有']
function splitPicked(reply: string, names: readonly string[]) {
  // 模型偶尔会把整个回答包进 ``` 代码块：剥掉外面这层
  // 里面还有别的 ``` 的不算：那是正文自己以代码块开头、又以代码块结尾
  const fenced = /^\s*```[^\n]*\n([\s\S]*?)\n```\s*$/.exec(reply)?.[1]
  const raw = fenced !== undefined && !fenced.includes('```') ? fenced : reply
  const t = raw.trimStart()
  const nl = t.indexOf('\n')
  // 模型偶尔会给标记行或招式名加引号、括号、加粗
  const clean = (x: string) => x.replace(/^[*`"'“‘「『【《\s]+|[*`"'”’」』】》。.\s]+$/g, '')
  const m = /^(?:选用|使用|所用|用了)?招式[*_`]*[:：]\s*(.*)$/.exec(clean(nl < 0 ? t : t.slice(0, nl)))
  if (!m) return { used: [] as string[], text: raw.trim() }
  const known = (x: string) => names.includes(x) || NONE_WORDS.includes(x)
  // 像个名字：短、中间没有句读
  const nameLike = (x: string) => known(x) || ([...x].length <= 12 && !/[。；;：:！!？?\s]/.test(x))
  // 模型偶尔会在真招式名旁边编一个库里没有的，这种丢掉就行。但一个真名字都没有时，认不出的词多半是正文
  // （比如"招式：无，先别发布"），整段保留
  const marks = (list: string[]) => list.every(known) || (list.some(x => names.includes(x)) && list.every(nameLike))
  // 先只按顿号逗号拆（招式名里可以有空格），不行再连空格一起拆
  let tokens = (m[1] ?? '').split(/[、,，+＋/｜|]+/).map(clean).filter(Boolean)
  if (!marks(tokens)) {
    tokens = (m[1] ?? '').split(/[、,，+＋/｜|\s]+/).map(clean).filter(Boolean)
    if (!tokens.every(known)) return { used: [] as string[], text: raw.trim() }
  }
  return { used: [...new Set(tokens.filter(x => names.includes(x)))], text: (nl < 0 ? '' : t.slice(nl + 1)).trim() }
}

// 边生成边显示用：回答还没写完时，已经可以放进输入框的那部分正文。标记行还没写完（分不清是不是标记）时返回 null
function partialBody(raw: string, names: readonly string[] | null) {
  const t = raw.trimStart()
  if (!names) return t
  if (t.length < 4) return null
  // 以 ``` 开头的等写完再说：最后落地时会把外面这层剥掉
  if (t.startsWith('```')) return null
  if (!/^[*"“「『]*(?:选用|使用|所用|用了)?招式[*_`]*[:：]/.test(t)) return t
  return t.includes('\n') ? splitPicked(t, names).text : null
}

// 还没填的缺口（增强留下的【待补充：…】）
const GAP = /【待补充[:：][^】\n]*】/
// 把一段提示词放进输入框：【…】是要用户自己填的地方，标成醒目的颜色，光标停在第一个上面，不用按方向键去找
const SLOT = /【[^】\n]{0,60}】/g
function fillSlots($: EngineInterface, text: string) {
  const slots = [...text.matchAll(SLOT)].map(m => ({ start: m.index, end: m.index + m[0].length }))
  if (!slots.length) return $.prompt.fill({ text, mode: 'replace' })
  // 有【待补充】就停在它上面：那是一定要填的；别的【】可能是用户自己写的书名、栏目名
  const gap = text.search(GAP)
  return $.prompt.fill({ text, mode: 'replace', cursor: gap >= 0 ? gap : slots[0]!.start, decorations: slots.map(r => ({ ...r, color: 'warning', bold: true })) })
}

// 输入框里现在的草稿，去掉末尾的 ++ 标记
const draftNow = async ($: EngineInterface) => (await $.prompt.read()).text.replace(BROWSE_MARK, '').replace(ENHANCE_MARK, '').trim()

// 取走开招式库时收起来的草稿。招式库在宽窗口里是靠边常驻的，收起之后用户可能又在输入框里打了字：
// 两段接在一起（收起的在前），哪边都不丢。shown 是输入框里现在那一段
async function takeDraft($: EngineInterface) {
  const held = parked
  parked = null
  const shown = await draftNow($)
  return { held, shown, text: [held, shown].filter(Boolean).join('\n') }
}

// 提交被拦下后，引擎会把被拦的那段文字放回输入框；要动输入框得等它放完，不然会被盖掉。
// 会话在等的这一下里结束，等待会被掐掉，那不算错；run 自己出的错照常往外抛。
// expect：引擎会放回去的那段文字。等的这一下里用户已经接着打字（输入框不再是它），就不动输入框，不盖他新打的字
const later = ($: EngineInterface, expect: string, run: () => unknown) =>
  void $.clock.sleep(UNDO_DELAY_MS).then(
    async () => {
      const now = (await $.prompt.read()).text.trim()
      if (now === '' || now === expect.trim()) await run()
    },
    () => {},
  )

// 结果钉在输入框下面：改写后的提示词一长，助手栏会被输入框挤出屏幕，这一行还在
const pin = ($: EngineInterface, text: string | null) => $.ui.status(text ?? undefined)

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
  // 用户的短话多半是在接助手最后那条回复，而要他定的事、下一步都写在末尾：这一条头尾都留
  const lastReply = recent.filter(m => m.role !== 'user' && m.text?.trim()).at(-1)
  for (const m of recent) {
    if (m.text?.trim()) lines.push(`${m.role === 'user' ? '用户' : '助手'}：${m === lastReply ? clipMiddle(m.text.trim(), 500, 1200) : clip(m.text.trim(), 600)}`)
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

type EnhanceOpts = {
  /** 按钮点的，还是草稿末尾 ++ 回车触发的 */
  from?: 'button' | 'mark'
  /** 用户点名的招式（面板里点的、++招式名、采用了带招式的建议）；不给就按设置自动挑 */
  forced?: Playbook | null
  /** ++ 路径上被拦下的原文。引擎会把它放回输入框，判断"用户有没有动过输入框"时要认得它 */
  submitted?: string
}

// draft：已经去掉标记的草稿
// 返回有没有接下这次活。接下之后才失败或取消的，这里自己会把原稿放回输入框
async function enhance($: EngineInterface, draft: string, { from = 'button', forced = null, submitted = draft }: EnhanceOpts = {}): Promise<boolean> {
  const text = draft.trim()
  if (!text) {
    $.ui.toast('先在输入框写个草稿，再点增强')
    return false
  }
  // 已有一次在跑就不再发第二次，否则「取消」不知道该停哪个，撤销也会存错原稿
  if ((await read($, busy)) === 'enhancing') {
    $.ui.toast('正在增强，等它完成或点取消')
    return false
  }
  const stop = new AbortController()
  enhancing = stop
  await update($, busy, () => 'enhancing')
  await update($, note, () => null)
  await update($, ready, () => null)
  readyOriginal = null
  // 旧的"下一步"不清掉，会一直挡在增强结果前面
  await update($, suggestion, () => null)
  // 这次增强最后一次写进输入框的内容；null 是还没写过
  let written: string | null = null
  // 输入框里现在的字我们认不认得：还没写过时，认开始时的草稿、被拦下的原文、空；写过之后只认上次写进去的那一版。
  // 不认得，说明等的这会儿用户自己改了输入框，之后就不能再往里写、盖掉他新打的字
  const untouched = async () => {
    const now = (await $.prompt.read()).text.trim()
    return written !== null ? now === written.trim() : now === '' || now === text || now === submitted.trim()
  }
  // 写了半截的改写一旦进了输入框，原稿就只剩撤销里这一份：写第一截时存进去，存之前的旧值记在 prevUndo
  let kept = false
  let prevUndo: string | null = null
  // 取消或失败：输入框还是我们认得的样子，就换回干净的原稿（去掉 ++ 标记、去掉写了半截的改写）；用户改过就不碰。
  // 返回输入框现在是不是原稿
  const restore = async () => {
    if (!(await untouched())) return false
    if ((await $.prompt.read()).text.trim() === text) return true
    return (await $.prompt.fill({ text, mode: 'replace' })).isFilled
  }
  const giveUp = async (why: string) => {
    const back = await restore()
    // 原稿已经回到输入框：撤销恢复成这次增强之前的样子。没回去（用户在半截改写上动过）：原稿留在撤销里，并说清楚
    if (kept && back) await update($, undo, () => prevUndo)
    const said = kept && !back ? why.replace('原稿未改动', '输入框你改过，没有动它；原稿按撤销（ctrl+x u）换回') : why
    await update($, note, () => said)
    pin($, `✨ ${said}`)
    return true
  }
  try {
    pin($, forced ? `✨ 正在按招式「${forced.name}」增强…` : '✨ 正在增强…')
    const { playbook } = await read($, prefs)
    const isShort = text.length <= SHORT_DRAFT
    const context = await recentContext($)
    // 点名的只带那一招；自动的带上整个清单让模型挑；关了或库是空的就和以前一样
    const lib = !forced && playbook ? await tryLoadPlaybooks($) : null
    const catalog = forced ? { text: playbookBlock(forced), names: [forced.name], left: 0 } : lib ? catalogOf(lib.list) : null
    const pick = forced ? forced.name : catalog?.names.length ? 'auto' : 'off'
    const names = pick === 'off' ? null : catalog!.names
    const ask = `${context.text ? `${context.text}\n\n` : ''}草稿：\n${text}`
    const reply = $.model.stream(
      {
        model: 'sonnet',
        system: enhanceSystem(isShort ? SHORT_RULE : AUTO_RULE, pick),
        // 招式库每次都一样，放最前面并标记缓存：几分钟内连着增强，这一大段不用重新算
        prompt: names ? [{ text: `招式库：\n${catalog!.text}\n\n`, cache: true as const }, { text: ask }] : ask,
        maxTokens: 2000,
        // 改写提示词不需要长时间思考，低强度明显更快
        effort: 'low',
        timeoutMs: ENHANCE_TIMEOUT_MS,
      },
      { signal: stop.signal },
    )
    // 边生成边写进输入框：第一行的招式标记读完之后，正文每多一截就刷一次
    let raw = ''
    let edited = false
    try {
      for await (const piece of reply) {
        raw += piece.text
        if (stop.signal.aborted) break
        if (edited) continue
        const part = partialBody(raw, names)
        if (part && part.length - (written?.length ?? 0) >= STREAM_STEP) {
          if (!(await untouched())) edited = true
          else if ((await $.prompt.fill({ text: part, mode: 'replace' })).isFilled) {
            if (!kept) {
              prevUndo = await read($, undo)
              await update($, undo, () => text)
              kept = true
            }
            written = part
          }
        }
      }
    } catch (err) {
      // 取消会让读流的这一下抛错，那是预期内的；别的错照常往外抛
      if (!stop.signal.aborted) throw err
    }
    // 用户已取消：哪怕模型恰好在这一刻返回了，也不往输入框里填。中途离开的流没有结果可等
    if (stop.signal.aborted) return await giveUp('已取消，原稿未改动')
    const r = await reply.result
    if (!r.isAnswered) {
      // 失败要说出来，原稿留在输入框不动
      // 接口报错时带上状态码和类别：是限流、过载还是请求本身有问题，一眼能分清
      const why = r.reason === 'aborted' ? `增强超时（${ENHANCE_TIMEOUT_MS / 1000} 秒）` : r.reason === 'api-error' ? `增强失败（接口报错 ${r.status ?? '无响应'} · ${r.error}）` : `增强失败（${r.reason}）`
      return await giveUp(`${why}，原稿未改动`)
    }
    const picked = names ? splitPicked(r.text, names) : { used: [] as string[], text: r.text.trim() }
    const used = forced ? [forced.name] : picked.used
    if (!picked.text) return await giveUp('增强没有返回内容，原稿未改动')
    const unread = (await read($, skipped)).length
    // 用了招式就把招式名说在最前面：这是用户最想知道的依据
    const how = [
      used.length ? `用了招式：${used.join('、')}` : isShort ? '草稿短，只理顺没展开' : '',
      describeContext(context),
      catalog?.left ? `招式库太大，${catalog.left} 条没参与自动匹配` : '',
      lib?.error ? `招式库没读到（${clip(lib.error, 60)}），这次没用招式` : '',
      lib && !lib.error && unread ? `招式库有 ${unread} 处没读进来，打开招式库看原因` : '',
    ].filter(Boolean).join('，')
    if (edited || !(await untouched())) {
      // 等的这会儿用户自己改了输入框：不覆盖，把增强稿留着，由他决定换不换
      await update($, ready, () => picked.text)
      // 输入框里是改过的半截改写时，换上增强稿之后撤销仍要能回到最初的原稿
      readyOriginal = kept ? text : null
      await update($, note, () => `增强稿已备好（${how}）。你中途改了输入框，没有覆盖；点「用增强稿」换上${kept ? '，原稿按撤销换回' : ''}`)
      pin($, '✨ 增强稿已备好，没有覆盖你刚改的内容 · 点助手栏的「用增强稿」换上')
      return true
    }
    if (!(await fillSlots($, picked.text)).isFilled) return await giveUp('输入框暂时不可写，稍后再试')
    await update($, undo, () => text)
    await update($, note, () => `已增强（${how}），检查后回车；不满意按撤销`)
    pin($, `✨ 已增强${used.length ? ` · 招式：${used.join('、')}` : ''} · ${GAP.test(picked.text) ? '先把标黄的【待补充】填上再回车' : '回车发送'} · 不满意按 ctrl+x u 换回原稿`)
    return true
  } finally {
    if (enhancing === stop) enhancing = null
    await update($, busy, () => null)
  }
}

// 面板里点了某一招。有草稿：按这招改写草稿。没草稿，或这招是整段用的：把正文原样放进输入框，自己填【】
async function usePlaybook($: EngineInterface, pb: Playbook) {
  // 增强还在跑，这时接不了新活。暂存的草稿不动：关面板时照常放回输入框
  if ((await read($, busy)) === 'enhancing') {
    $.ui.toast('正在增强，等它完成或点取消')
    return
  }
  // 先取走暂存的草稿再关面板：关面板的钩子看到没有暂存，就不会多放一次
  const { held, shown, text } = await takeDraft($)
  await $.ui.close({ id: PLAYBOOK_PANE })
  const taken = await applyPlaybook($, pb, text, shown)
  // 这一招没用上（输入框不可写之类）：把收起来的草稿放回去，不能让它凭空消失
  if (!taken && held && (await draftNow($)) === shown) await $.prompt.fill({ text, mode: 'replace' })
}

// 面板里点「存成新招式」：不另做一套存法，把草稿包成一句请求放回输入框，回车后由主对话里的 Claude 起名、写"何时用"、查重名再存
async function savePlaybook($: EngineInterface) {
  if ((await read($, busy)) === 'enhancing') {
    $.ui.toast('正在增强，等它完成或点取消')
    return
  }
  if (!parked && !(await draftNow($))) {
    $.ui.toast('先把要存的提示词放进输入框，再点这里')
    return
  }
  const { text: draft } = await takeDraft($)
  await $.ui.close({ id: PLAYBOOK_PANE })
  const filled = await $.prompt.fill({ text: `把下面这段提示词存进招式库：\n\n${draft}`, mode: 'replace' })
  if (!filled.isFilled) {
    // 没放成：把草稿还回去
    if (!(await $.prompt.read()).text.trim()) await $.prompt.fill({ text: draft, mode: 'replace' })
    await update($, note, () => '输入框暂时不可写，稍后再试')
    return
  }
  await update($, undo, () => draft)
  await update($, note, () => '回车后 Claude 会帮你起名、写"何时用"并存进招式库；不存了按撤销')
  pin($, '✨ 回车后由 Claude 存进招式库 · 不存了按 ctrl+x u 换回原稿')
}

// 返回这一招有没有用上。shown：输入框里现在显示的那一段（和 draft 不一样时要告诉增强，不然它会当成用户中途改了稿）
async function applyPlaybook($: EngineInterface, pb: Playbook, draft: string, shown = draft): Promise<boolean> {
  if (draft && !isWhole(pb)) return enhance($, draft, { forced: pb, submitted: shown })
  // 增强正在往输入框里写的时候，不能再塞一份模板进去
  if ((await read($, busy)) === 'enhancing') {
    $.ui.toast('正在增强，等它完成或点取消')
    return false
  }
  const filled = await fillSlots($, draft ? `${pb.body}\n\n我的情况：${draft}` : pb.body)
  if (!filled.isFilled) {
    await update($, note, () => '输入框暂时不可写，稍后再试')
    return false
  }
  await update($, suggestion, () => null)
  await update($, undo, () => draft || null)
  await update($, note, () => `已放入招式「${pb.name}」，把【】换成你的情况后回车${draft ? '；不满意按撤销' : ''}`)
  pin($, `✨ 已放入招式「${pb.name}」 · 把标黄的【】换成你的情况后回车${draft ? ' · ctrl+x u 换回原稿' : ''}`)
  return true
}

// 换回增强前的原稿。按钮和末尾 -- 都走这里
async function undoEnhance($: EngineInterface, original: string) {
  await $.prompt.fill({ text: original, mode: 'replace' })
  await update($, undo, () => null)
  await update($, note, () => '已恢复原稿')
  pin($, null)
}

// 状态栏是另一个进程，Claude Code 不告诉它窗口有多宽；画助手栏时这边知道，写到临时目录里转告它，
// 它才能按窗口宽度决定省略什么。文件名里带会话号：同时开着的几个窗口宽度各不相同
// 记的是"哪个会话、多宽"：/clear 之后会话号换了、宽度没变，也要给新会话再写一份
let sharedKey = ''
async function shareWidth($: EngineInterface, cols: number) {
  const id = await $.session.id()
  if (sharedKey === `${id}:${cols}`) return
  sharedKey = `${id}:${cols}`
  // 要和状态栏那边 Node 的 os.tmpdir() 算出同一个目录：Windows 只认 TEMP、TMP（Git Bash 里设的 TMPDIR 它不看），别的系统先认 TMPDIR
  const tmp = ((await $.env.get('OS')) === 'Windows_NT'
    ? ((await $.env.get('TEMP')) ?? (await $.env.get('TMP')) ?? `${(await $.env.get('SystemRoot')) ?? 'C:\\Windows'}\\temp`)
    : ((await $.env.get('TMPDIR')) ?? (await $.env.get('TMP')) ?? (await $.env.get('TEMP')) ?? '/tmp')
  ).replace(/[\\/]+$/, '')
  await $.fs.write(`${tmp}/cc-statusline-cols-${id}.json`, JSON.stringify({ cols }))
}

// ---------- 收工卡：回复里"等你定"的事和产出的文件，做成输入框上方能点的按钮 ----------
// 长报告里这两样最要紧，却最容易被顶出屏幕。只按固定的小标题去取，不调模型；取不到就不显示
const ASK_WORD = '等你定|等我定|待你定|待你确认|待确认|需要你定|需要你确认|需要你决定|请你确认|请你定|请你决定|等你确认|等你决定|等你拍板|要你拍板|你来定'
const ASK_HEAD = new RegExp(ASK_WORD)
// "无需待确认""没有等你定的"是在说没有
const ASK_NONE = /无需|不需要|没有|暂无|不用/
const NOTHING = /^(?:无|暂无|没有|没有了|不需要|无需|none|n\/a)[。.！!]?$/i
const FILES_WORD = /^(?:产出物|交付物|产出文件|交付文件)/
const LIST_ITEM = /^(\s*)(?:\d+[.、)）]|[-*•])\s+(.+)$/
const SHORT_LINK = /[\\/]\.claude[\\/]o[\\/][0-9a-f]+/
// 卡片上最多排几条；回复里再多也照实数，只是不全做成按钮
const MAX_ASKS = 5
const MAX_FILES = 24
const unmark = (t: string) => t.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').trim()

// 一行是不是小标题：# 开头、整行加粗（后面可以跟一个括号说明），或不长且以冒号结尾。是就返回标题文字。
// 缩进的行是上一条的补充（"  说明："），不是小标题
function headingOf(line: string) {
  if (/^\s{2,}/.test(line)) return null
  const t = line.trim()
  const m = /^#{1,6}\s+(.+)$/.exec(t) ?? /^\*\*([^*]+)\*\*\s*(?:[（(][^）)]*[）)])?\s*[:：]?$/.exec(t) ?? ([...t].length <= 40 ? /^([^\s\d\-*•#`|>].*)[:：]$/.exec(t) : null)
  return m ? unmark(m[1]!) : null
}
const isAskHead = (head: string) => ASK_HEAD.test(head) && !ASK_NONE.test(head) && [...head].length <= 30

// "小红书名额等你定：…"留下"小红书名额"；"还等你定""只剩一件事等你定""等你定的三件事"什么都不留
function subjectOf(head: string) {
  const [before = '', after = ''] = head.split(ASK_HEAD)
  const lead = before.replace(/^(?:还有|只剩|还剩|另有|有|还)?[一两二三四五六七八九十\d]*(?:件事|件|处|项|条)?$/, '')
  const tail = after.replace(/^的?[一两二三四五六七八九十\d\s]*(?:件事|件|处|项|条)?$/, '')
  return (lead + tail).trim()
}

// 回复里等用户定的事。三种写法都认（都是从真实回复里量出来的）：
// "等你定"小标题下面的清单；清单里的一条"- **等你定的**："下面再缩进的清单；一行写完的"**等你定**：要不要登录。"
// 只要和第一条缩进一样的条目，缩得更深的是上一条的补充说明
function asksOf(answer: string) {
  const out: string[] = []
  const push = (text: string) => {
    const t = unmark(text)
    if (t && !NOTHING.test(t) && !out.includes(t)) out.push(t)
  }
  let inside = false
  let fenced = false
  let indent = -1
  for (const line of answer.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced
    if (fenced) continue
    const item = LIST_ITEM.exec(line)
    // 去掉清单符号再看：这一行可能是"- **等你定的**："这种写在清单里的小标题，也可能是一行写完的
    const body = item ? item[2]! : line
    const head = headingOf(item ? body.trim() : line)
    if (head !== null && (!item || isAskHead(head))) {
      inside = isAskHead(head)
      indent = -1
      continue
    }
    const inline = /^([^：:]{2,18})[:：]\s*(\S.*)$/.exec(unmark(body))
    if (inline && isAskHead(inline[1]!) && !(inside && item && indent >= 0 && item[1]!.length === indent)) {
      const subject = subjectOf(inline[1]!)
      if (!NOTHING.test(inline[2]!.trim())) push(subject.length >= 2 ? `${subject}：${inline[2]}` : inline[2]!)
      inside = false
      continue
    }
    if (!inside || !item) continue
    if (indent < 0) indent = item[1]!.length
    if (item[1]!.length === indent) push(item[2]!)
  }
  return out.slice(0, 20)
}

// 按钮和侧栏上用的短说法：一条里的第一句
function askLabel(ask: string) {
  const cut = /^(.{6,}?[？?])/.exec(ask) ?? /^(.{6,}?)[。；;]/.exec(ask)
  return (cut?.[1] ?? ask).replace(/[。.；;]+$/, '')
}

const countOf = (text: string, re: RegExp) => (text.match(re) ?? []).length

// 回复里写的路径 → 能交给系统的路径。句末标点去掉；右括号只有前面没有配对的左括号时才算句子的
function tidyPath(raw: string, home: string) {
  let path = raw.trim().replace(/^file:\/\//, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    // 不是合法的转义就按原样用
  }
  path = path.replace(/^~(?=[\\/])/, home).replace(/:\d+(?::\d+)?$/, '')
  for (;;) {
    const last = path.at(-1) ?? ''
    if (/[.,;:。，；：、」"'”’]/.test(last)) path = path.slice(0, -1)
    else if (/[)）]/.test(last) && countOf(path, /[(（]/g) < countOf(path, /[)）]/g)) path = path.slice(0, -1)
    else break
  }
  if (path.length > 3) path = path.replace(/[\\/]+$/, '')
  return (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path)) && path.length >= 2 ? path : ''
}

// "产出物"那一行（常带括号说明："产出物（链接是手写的）："）到回复结尾或下一个 # 标题之间提到的本机路径。
// 回复里提到好几次"产出物"时取最后一处：交付清单在结尾
function pathsOf(answer: string, home: string) {
  const lines = answer.split('\n')
  const isHead = (l: string) => {
    if (/^\s{2,}/.test(l)) return false
    const t = unmark(l.trim().replace(/^#{1,6}\s+/, '').replace(/^[-*•]\s+/, ''))
    return FILES_WORD.test(t) && [...t].length <= 80
  }
  let start = -1
  let inFence = false
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) inFence = !inFence
    else if (!inFence && isHead(l)) start = i
  })
  if (start < 0) return []
  const found: { path: string; label: string | null }[] = []
  const add = (raw: string, label: string | null = null) => {
    const path = tidyPath(raw, home)
    if (path && !found.some(f => f.path === path)) found.push({ path, label })
  }
  let fenced = false
  for (const [i, line] of lines.slice(start).entries()) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced
      continue
    }
    if (i > 0 && !fenced && /^#{1,6}\s/.test(line.trim())) break
    // 链接脚本的输出：file:///…  名字。"所在文件夹"那几行是给人点开目录用的，不算产出
    const link = /^\s*(?:[-*]\s+)?(file:\/\/\S+)\s{2,}(.+)$/.exec(line)
    if (link) {
      const name = unmark(link[2]!)
      // 链接后面跟的是完整路径（一行写全的写法）就用路径，跟的是名字就用链接、名字当按钮上的字
      if (/^(?:~?\/|[A-Za-z]:[\\/])/.test(name)) add(name)
      else if (!/所在文件夹/.test(name)) add(link[1]!, name)
      continue
    }
    if (fenced) {
      // 代码块里只认"整行就是一个路径"的（原样贴的清单）；命令示例里的路径（cat /tmp/x）不是产出
      const whole = /^\s*(?:[-*]\s+)?((?:~?\/|[A-Za-z]:[\\/])\S.*)$/.exec(line)
      if (whole && !/\s{2,}|\s[-|>&<]/.test(whole[1]!)) add(whole[1]!)
      continue
    }
    for (const m of line.matchAll(/`((?:~?\/|[A-Za-z]:[\\/])[^`\n]+)`/g)) add(m[1]!)
    let rest = line.replace(/`[^`\n]*`/g, ' ')
    for (const m of rest.matchAll(/\]\(((?:file:\/\/)?~?\/(?:[^()\s]|\([^()\s]*\))+)\)/g)) add(m[1]!)
    rest = rest.replace(/\]\((?:[^()]|\([^()]*\))*\)/g, ' ')
    for (const m of rest.matchAll(/(^|[\s（(：:「|])((?:\/Users|\/Volumes|\/home|\/tmp|\/private|\/opt|~)\/[^\s`，。；（(）)」|]+|[A-Za-z]:\\[^\s`，。；（(）)」|]+)/g)) {
      // 裸写的路径遇到空格和括号就断了，半截可能恰好是另一个真文件：看着像被截断的宁可不要
      const after = rest.slice(m.index + m[0].length)
      const next = /^ (\S+)/.exec(after)?.[1] ?? ''
      if (/[\\/]/.test(next) && !/^(?:~?\/|[A-Za-z]:[\\/]|file:)/.test(next)) continue
      if (/^[（(][^）)\s]*[）)][^\s，。；、]/.test(after)) continue
      add(m[2]!)
    }
  }
  return found
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

// 这一轮主对话用写文件、改文件的工具动过的文件；每轮开始清空
let touched: string[] = []

async function buildWrap($: EngineInterface, answer: string, edited: readonly string[]): Promise<Wrap | null> {
  const home = ((await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? '').replace(/[\\/]+$/, '')
  const listed = pathsOf(answer, home)
  const all = [...listed, ...edited.map(path => ({ path, label: null as string | null }))]
  const files: WrapFile[] = []
  const at = new Map<string, number>()
  for (const f of all) {
    if (files.length >= MAX_FILES) break
    // 回复里写了但盘上没有的（写错了、已经挪走了）不做成按钮：点了打不开比没有更糟
    if (!(await $.fs.exists(f.path).catch(() => false))) continue
    const st = await $.fs.stat(f.path, { resolve: true }).catch(() => null)
    // 短链接和完整路径常常各列一遍：按它们最后指向的地方认，同一个文件只留一个按钮，路径用真的那个
    const real = st?.realPath ?? f.path
    const isShort = SHORT_LINK.test(f.path)
    const had = at.get(real)
    if (had !== undefined) {
      if (!isShort) files[had]!.path = f.path
      continue
    }
    const isDir = st?.kind === 'dir'
    at.set(real, files.length)
    files.push({ path: isShort ? real : f.path, label: (f.label ?? baseName(real)).replace(/[\\/]+$/, '') + (isDir ? '/' : ''), isDir })
  }
  // 重名的往上带目录，带到分得清为止
  for (let depth = 2; depth <= 6; depth++) {
    const seen = new Map<string, number>()
    for (const f of files) seen.set(f.label, (seen.get(f.label) ?? 0) + 1)
    const same = files.filter(f => (seen.get(f.label) ?? 0) > 1)
    if (!same.length) break
    for (const f of same) f.label = f.path.split(/[\\/]/).filter(Boolean).slice(-depth).join('/') + (f.isDir ? '/' : '')
  }
  const asks = asksOf(answer)
  if (!asks.length && !files.length) return null
  // 图形窗口看改动是 cmux 的本事；这一轮确实动过文件才给这个按钮
  const hasDiff = edited.length > 0 && !!(await $.env.get('CMUX_WORKSPACE_ID'))
  return { asks, files, hasDiff }
}

// 点了"等你定"的某一条：把"关于「…」："放进输入框，接着打答复就行。输入框里已经有字就接在后面，不盖掉
async function answerAsk($: EngineInterface, ask: string) {
  const lead = `关于「${clipW(askLabel(ask), 60)}」：`
  // 只往后接，不读出来再整段写回：读和写之间用户打的字不能被盖掉。读一下只为了决定要不要先换行
  const now = (await $.prompt.read()).text
  const filled = await $.prompt.fill({ text: (now && !/\n$/.test(now) ? '\n' : '') + lead, mode: 'append' })
  if (!filled.isFilled) $.ui.toast('输入框现在写不进去，稍后再点一次')
}

// 点了某个文件：在访达（资源管理器）里选中它；文件夹直接打开
async function reveal($: EngineInterface, file: WrapFile) {
  const isWindows = (await $.env.get('OS')) === 'Windows_NT'
  // 点的时候再看一眼它到底是什么、最后指向哪：卡片做好以后目标可能换了，链接后面也可能是个应用包
  const st = await $.fs.stat(file.path, { resolve: true }).catch(() => null)
  const target = st?.realPath ?? file.path
  const isDir = st ? st.kind === 'dir' : file.isDir
  // 名字带扩展名的文件夹可能是应用包（Foo.app），open 它等于启动它。路径是从回复里取的，只选中、不打开
  const canEnter = isDir && !/\.[A-Za-z0-9]+$/.test(baseName(target))
  const argv = isWindows
    ? ['explorer.exe', isDir ? file.path : `/select,${file.path}`]
    : (await $.fs.exists('/usr/bin/open').catch(() => false))
      ? canEnter ? ['open', target] : ['open', '-R', target]
      : ['xdg-open', canEnter ? target : target.replace(/\/[^/]*$/, '') || '/']
  try {
    const r = await $.process.run(argv, { timeoutMs: 8000 })
    // 资源管理器打开成功也会返回 1，不能按退出码判断
    if (r.exitCode !== 0 && !isWindows) $.ui.toast(`打不开 ${file.label}：${clip(r.stderr.trim() || `退出码 ${r.exitCode}`, 80)}`)
  } catch (err) {
    $.ui.toast(`打不开 ${file.label}：${clip(String(err), 80)}`)
  }
}

// ---------- cmux 侧栏：告诉左边的会话列表，这个窗口现在是在等人还是做完了 ----------
// cmux 自己会显示"在跑"和最近一步动作，也会在轮次结束时发通知；它不知道的是这条回复里有没有等用户定的事。
// 不在 cmux 里（没有 CMUX_WORKSPACE_ID）时什么都不做
const SIDEBAR_KEY = 'cc_copilot'
type Sidebar = { text: string; icon: string; color: string; priority: number }
async function sidebar($: EngineInterface, state: Sidebar | null) {
  const workspace = await $.env.get('CMUX_WORKSPACE_ID')
  if (!workspace) return
  const cli = (await $.env.get('CMUX_BUNDLED_CLI_PATH')) ?? 'cmux'
  const args = state
    ? ['set-status', SIDEBAR_KEY, state.text, '--workspace', workspace, '--icon', state.icon, '--color', state.color, '--priority', String(state.priority)]
    : ['clear-status', SIDEBAR_KEY, '--workspace', workspace]
  await $.process.run([cli, ...args], { timeoutMs: 3000 })
}
// cmux 没开着、或者版本不认这条命令，都不该影响对话本身：侧栏少一行字而已
const tellSidebar = ($: EngineInterface, state: Sidebar | null) => void sidebar($, state).catch(() => {})

// 回复的第一句话，给侧栏当摘要
const firstLine = (answer: string) => unmark(answer.split('\n').map(l => l.replace(/^[#>\-*\s]+/, '').trim()).find(Boolean) ?? '')
const lastLine = (answer: string) => unmark(answer.trim().split('\n').pop() ?? '')

function sidebarOf(answer: string, asks: readonly string[]): Sidebar {
  if (asks.length) return { text: `等你定 ${asks.length} 件 · ${clipW(askLabel(asks[0]!), 36)}`, icon: 'hand.raised.fill', color: '#F5A623', priority: 6 }
  // 最后一句是问句：多半在等一句答复
  if (/[?？]\s*$/.test(lastLine(answer))) return { text: `等你回复 · ${clipW(lastLine(answer), 40)}`, icon: 'questionmark.circle.fill', color: '#F5A623', priority: 6 }
  // 其余的只说"回复了"：这一句是做成了还是卡住了，靠一句话猜不准，绿色的"做完了"会让人放心地略过一个其实没做成的窗口
  return { text: `已回复 · ${clipW(firstLine(answer), 40)}`, icon: 'text.bubble', color: '#8E8E93', priority: 3 }
}

// 在 cmux 的图形窗口里看这一轮改了什么
async function showDiff($: EngineInterface) {
  const workspace = await $.env.get('CMUX_WORKSPACE_ID')
  if (!workspace) return
  const cli = (await $.env.get('CMUX_BUNDLED_CLI_PATH')) ?? 'cmux'
  try {
    const r = await $.process.run([cli, 'diff', '--last-turn', '--workspace', workspace, '--title', '这一轮的改动'], { timeoutMs: 10_000 })
    if (r.exitCode !== 0) $.ui.toast(`改动窗口没打开：${clip((r.stderr || r.stdout).trim(), 80)}`)
  } catch (err) {
    $.ui.toast(`改动窗口没打开：${clip(String(err), 80)}`)
  }
}

// 一排按钮里放得下几个：每个按钮比文字多占 4 格（两边的方括号和空格），按钮之间再隔 1 格
function fitCount(labels: readonly string[], budget: number) {
  let used = 0
  let n = 0
  for (const label of labels) {
    used += widthOf(label) + 5
    if (used > budget) break
    n += 1
  }
  return n
}

const SAVE_RULE = {
  id: 'cc-copilot:playbooks',
  scope: 'session',
  text: `# 招式库
用户说"把这条存进招式库"（或"存成招式""收藏这个提示词"）时：在 ~/${OWN_DIR}/ 新建 <名称>.md，格式照同目录的 _说明.md（开头几行写 名称、何时用、别名、出处，后面是提示词正文，要用户自己填的地方用【】标出）。"何时用"写成"什么情况下该想起这一招"。存之前看有没有重名的；原文里的客户名、密钥、手机号这类内容不要存进去。存完告诉用户：名称、什么时候会用到、点名的写法（草稿末尾打 ++名称）。`,
} as const

// 不点增强、直接回车的话，由主对话里的 Claude 自己挑招：它看得到完整上下文，比单独问一次模型准，也不用多等。
// 这里只给目录，挑中了再读那一招的正文，免得每次都把几十招全带上
const routeText = (list: readonly Playbook[]) => `# 按上下文选招
用户说话常常很短（"继续""不行""数据怎么样"），意思在上文里。每次收到他的话，先接着上文想清楚：他在说哪件事、想要什么结果。先问自己：不看招式，这句话要做哪件事、做成什么样，清不清楚？清楚就直接做，不用招。不清楚、下面又有一招正好对得上"何时用"的，先用 Read 读那个文件，照里面的做法做，【】用上文的信息填，填不出又影响结果的才问。
- 以上文为准，不对字面：引号里是他常说的短话，只是线索。同一句"发"，可能是同意发布，也可能是在回答你的问题；"做好先给我看，再发"说的是以后的事，现在要做的是前半句。
- 招式是给"要什么结果清楚、怎么做才算好却没说"的话用的。下面这些直接办，不用招：
  - 同意、拒绝、选了某个方案、回编号、回答你刚问的问题、补一个事实或偏好（"先用 B""以后都用这个模型"）
  - 话里已经说清具体动作的：改哪几处、装什么、跑什么、按定好的排期或计划执行
  - 只改成品里的某一处（"换个男声""把这段放进那一页"）：就改那一处，不当成整件返工
  - 带着"继续""不行""发""好的"这些字、后面却说清了做什么的（"继续隐藏旧视频""不行，都换成 D 版""每个号提交 15 件""按 8 点一起排上"）：照后面说的做
  - 打开或给他看某一个东西；问一个为什么；等一件事跑完把结果发他
- 只从下面的清单里挑，一次只用一招。几招都沾边，选最贴他要的结果的；拿不准就不用，照常做，也不用说明没用。按他要的结果挑，不按他的语气挑：嫌文字写得差是要把字写好，问"为什么还没好"是要查原因，要"列出来我逐条看"是要一眼看全。已经有技能（skill）或项目流程管这件事的，用那个。
- 招式只补做法，不改变他要的是什么。用户这次说的话、项目规则和授权范围都在它前面：
  - 他在提问、复盘、评估、查看，就只给结论和改法，不动文件，等他说改再改
  - 他说过"先别动手""只看不改"，在他放开之前一直算数
  - 不因为用了招就多改文件、多派活、多发布、多删除、多花钱。招式里顺带的活他没提的，列出来给他定
- 步骤按事情大小取用：一两句话能答的、几分钟的小事，只取用得上的那几条，别走完整套。
- 用了就在回复里顺带说一句"按「招式名」做的"。这份对话里读过的招不用再读。
${list.map(p => `- ${p.name}：${p.when}${p.says ? `（"${p.says.split(/[,，、]\s*/).slice(0, 5).join('""')}"）` : ''} → ${p.path}`).join('\n')}`
// 目录在一次会话里保持不变：系统提示词一变，前面攒的缓存就全作废。中途新存的招式用 ++ 点名马上能用，新会话起自动参与
let routeCache: string | null = null

// 收工卡是按小标题去取的；告诉助手收尾时这两样怎么写，取得到的回复才多（实测没约定时"等你定"只取得到四成）
const WRAP_RULE = {
  id: 'cc-copilot:wrap',
  scope: 'session',
  text: `# 收尾写法
一轮做完、回复里有要用户拍板的事时：单独起一个小标题「等你定」，下面列成编号清单，一条一件，每条第一句就是要定的事。没有就不写这个小标题。交付了文件时：在回复末尾的小标题「产出物」下面，每个文件一行写完整路径。`,
} as const

// 输入框里按 ctrl+x e：没在跑就增强当前草稿，在跑就取消
async function chordEnhance($: EngineInterface) {
  if ((await read($, busy)) === 'enhancing') enhancing?.abort()
  else await enhance($, await draftNow($))
}

// 输入框里按 ctrl+x u：换回增强前的原稿
async function chordUndo($: EngineInterface) {
  const original = await read($, undo)
  if (original !== null) await undoEnhance($, original)
  else $.ui.toast('没有可以撤销的增强')
}

// afterDrop：从 ++? 回车进来时，被拦下的那段文字。要等引擎把它放回输入框之后再收草稿
async function openPlaybooks($: EngineInterface, afterDrop: string | null = null) {
  // 先开再读库。打开这一下必须在触发它的那次按键或回车的处理里发起：这样才算人要开的，任何宽度都放得下
  // （晚一步再开，引擎会当成插件自作主张，窄窗口不给放）
  const opening = $.ui.open({ id: PLAYBOOK_PANE, title: '招式库', focus: true, closeOnEscape: true })
  void tryLoadPlaybooks($)
  const opened = await opening
  if (!opened.isPlaced) return opened
  // 输入框里有字时，面板拿不到键盘。把草稿收起来、清空输入框，再要一次键盘；没选就关时由 ui.close 放回去
  if (afterDrop !== null) later($, afterDrop, () => grabKeyboard($))
  else void grabKeyboard($)
  return opened
}

async function grabKeyboard($: EngineInterface) {
  // 增强正在往输入框里写：不动输入框
  if ((await read($, busy)) === 'enhancing') return
  if (!(await $.prompt.read()).text.trim()) return
  // 已经收着一段（面板开着时又打了字再按一次）：接在后面，不拿新的盖掉旧的
  parked = (await takeDraft($)).text || null
  await $.prompt.fill({ text: '', mode: 'replace' })
  await $.ui.open({ id: PLAYBOOK_PANE, title: '招式库', focus: true, closeOnEscape: true })
}

export const register: Register = on => {
  let lastPrompt = ''
  // 主对话派单时记下任务原文，按描述对上之后出现的子代理
  const briefs = new Map<string, string>()
  // 上一次因为【待补充】没填被拦下的草稿：同样的内容第二次回车就放行
  let warned: string | null = null
  // 打 ++ 弹清单时顺手重读招式库，隔这么久才读一次
  let reloadedAt = 0

  on('session.start', async ($, e, next) => {
    const saved = (await $.store.get(STORE_KEY)) as Partial<Prefs> | undefined
    if (saved && typeof saved === 'object') {
      // 旧版存过的 style、expert 不再读
      await update($, prefs, () => ({ suggest: saved.suggest !== false, playbook: saved.playbook !== false }))
    }
    await $.command.register({ name: 'subagents', description: '打开子代理面板：派单原文、最近动作、回报' })
    await $.command.register({ name: 'playbooks', description: '打开招式库：攒下的好提示词，点一招用到当前草稿上' })
    await tryLoadPlaybooks($)
    routeCache = null
    return next(e)
  })

  // 招式库没选就关了（Esc、点 ✕）：把 ++? 暂存的草稿放回输入框
  on('ui.close', async ($, e, next) => {
    const result = await next(e)
    if (e.id === PLAYBOOK_PANE && parked !== null) {
      // 面板开着的时候用户可能又在输入框里打了字：收起的那段接在前面放回去，不盖掉新打的
      const { text } = await takeDraft($)
      await $.prompt.fill({ text, mode: 'replace' })
    }
    return result
  })

  // 输入框里打 ++ 就弹出招式清单：接着打字筛选（名字、别名、何时用都能搜），选中后回车
  on('prompt.autocomplete', { token: /\+\+[^\s+]*$/ }, async ($, e, next) => {
    const base = await next(e)
    // ++ 前面紧挨着英文或数字的是正文（c++、i++），不弹
    const m = /^(.*?)(?<![A-Za-z0-9_+])\+\+([^\s+]*)$/.exec(e.token)
    if (!m) return base
    const q = (m[2] ?? '').toLowerCase()
    const now = await $.clock.now()
    if (now - reloadedAt > 5000) {
      // 不等它读完：这一下要快。刚存的新招式下一次按键就能看到
      reloadedAt = now
      void tryLoadPlaybooks($)
    }
    // 名字开头对上的排最前，其次名字里有、别名里有、"何时用"里有
    const rank = (p: Playbook) => {
      const name = p.name.toLowerCase()
      if (!q) return 0
      if (name.startsWith(q)) return 0
      if (name.includes(q)) return 1
      if (p.aliases.some(a => a.toLowerCase().includes(q))) return 2
      return `${p.when} ${p.says}`.toLowerCase().includes(q) ? 3 : -1
    }
    const all = await read($, playbooks)
    // 已经打全了一招的名字：只再提示名字更长的（「方案」之后还有「方案评审」），别名和用途沾边的不再陪着弹，不然菜单一直挡着回车
    const exact = !!q && all.some(p => p.name.toLowerCase() === q)
    const rows = all
      .map((p, i) => ({ p, i, r: rank(p) }))
      .filter(x => x.r >= 0 && x.p.name.toLowerCase() !== q && (!exact || x.p.name.toLowerCase().startsWith(q)))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .slice(0, 30)
      .map(({ p }) => ({ text: `${m[1] ?? ''}++${p.name}`, label: `++${p.name}`, description: `${p.isOwn ? '我攒的 · ' : ''}${isWhole(p) ? '整段用 · ' : ''}${p.when}` }))
    return { suggestions: [...base.suggestions, ...rows] }
  })

  // 打字时不用离开输入框：ctrl+x 再按 e 增强、k 招式库、u 撤销。
  // 这个钩子 50 毫秒内要答复，所以只发起动作、不等它做完
  on('ui.key', { component: 'Prompt', key: 'ctrl+x e' }, $ => {
    void chordEnhance($)
    return {}
  })
  on('ui.key', { component: 'Prompt', key: 'ctrl+x k' }, $ => {
    void openPlaybooks($)
    return {}
  })
  on('ui.key', { component: 'Prompt', key: 'ctrl+x u' }, $ => {
    void chordUndo($)
    return {}
  })

  // 让主对话里的 Claude 知道招式库在哪、怎么存：用户看到好提示词（原文、截图、文章都行）说一句"存进招式库"就能存
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const sections = [...composed.sections, SAVE_RULE, WRAP_RULE]
    // 没有 Read 的请求读不了招式正文，给目录也没用
    if (!e.tools?.includes('Read') || !(await read($, prefs)).playbook) return { sections }
    if (routeCache === null) {
      const list = (await read($, playbooks)).filter(p => !isWhole(p) && !p.isManual)
      if (!list.length) return { sections }
      routeCache = routeText(list)
    }
    return { sections: [...sections, { id: 'cc-copilot:route', scope: 'session' as const, text: routeCache }] }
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
    const result = await next(e)
    // 主对话写过、改过的文件记下来，轮次结束时放到收工卡上；被拦下的、工具自己报错没写成的不算
    const r = result as { deny?: unknown; isError?: unknown; result?: { isError?: unknown } } | undefined
    const isWritten = !(r?.deny || r?.isError || r?.result?.isError)
    if (call.agentId === undefined && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(call.tool) && isWritten) {
      const path = String(call.file_path ?? call.notebook_path ?? '')
      if (path && !touched.includes(path)) touched.push(path)
    }
    return result
  })

  // 新一轮开始：上一条回复的收工卡收掉，侧栏那行"等你定"也收掉（cmux 自己会显示在跑）
  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      touched = []
      await update($, wrap, () => null)
      tellSidebar($, null)
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    tellSidebar($, null)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // 只拦截本人在输入框里打的 ++，插件自己发出的提示不处理
    if (e.origin?.kind === 'composer') {
      const original = await read($, undo)
      if (original !== null && UNDO_MARK.test(e.text)) {
        later($, e.text, () => undoEnhance($, original))
        return { drop: '已换回增强前的原稿' }
      }
      if (BROWSE_MARK.test(e.text)) {
        const opened = await openPlaybooks($, e.text)
        return { drop: opened.isPlaced ? '打开招式库，挑一招用到这段草稿上' : '招式库面板暂时放不下，把窗口拉宽一些再试' }
      }
      if (ENHANCE_MARK.test(e.text) && e.text.replace(ENHANCE_MARK, '').trim()) {
        void enhance($, e.text.replace(ENHANCE_MARK, ''), { from: 'mark', submitted: e.text })
        return { drop: '✨ 正在增强提示词，完成后会放回输入框' }
      }
      // 重读一遍招式库：刚存进去的新招式也能马上点名。只在草稿里有 ++ 时才读
      const named = e.text.includes('++') ? parseNamed(e.text, (await tryLoadPlaybooks($)).list) : null
      if (named) {
        const { body, word, hit, many } = named
        if (hit && body && !isWhole(hit)) {
          void enhance($, body, { from: 'mark', forced: hit, submitted: e.text })
          return { drop: `✨ 正在按招式「${hit.name}」增强，完成后会放回输入框` }
        }
        if (hit) {
          // 没写草稿，或这一招是整段用的：把正文放进输入框
          later($, e.text, () => applyPlaybook($, hit, body))
          return { drop: `放入招式「${hit.name}」` }
        }
        // 对得上好几招：明显是想点名，拦下来让他说清楚；一招都对不上的当普通文字，照常发送
        if (many.length) return { drop: `「${word}」对得上好几招：${many.map(p => p.name).join('、')}。把名字打全一点（打 ++ 会弹出清单），或用 ++? 打开招式库挑` }
      }
      // 增强留下的【待补充】还没填就回车：拦一次提醒，光标放到缺口上；同样的内容再回车就照发
      if (GAP.test(e.text) && e.text !== warned) {
        warned = e.text
        later($, e.text, () => fillSlots($, e.text))
        return { drop: '还有【待补充】没填（标黄的地方）。填完再回车；不想填，再按一次回车直接发' }
      }
    }
    lastPrompt = e.text
    pin($, null)
    warned = null
    await update($, suggestion, () => null)
    await update($, note, () => null)
    await update($, undo, () => null)
    await update($, ready, () => null)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // 只给主会话出建议；子代理、被打断、没有文字回复的轮次跳过
    if (e.agentId) {
      await finishAgent($, e.agentId, e.answer ?? '')
      return result
    }
    if (e.isAborted || !e.answer?.trim()) return result
    // 收工卡和侧栏不调模型，每轮都做；后台任务跑完自己续上的那种轮次（没有用户提问）也要有
    const card = await buildWrap($, e.answer, touched)
    await update($, wrap, () => card)
    tellSidebar($, sidebarOf(e.answer, card?.asks ?? []))
    if (!lastPrompt) return result
    const { suggest, playbook } = await read($, prefs)
    if (!suggest) return result
    // 只提醒能直接融进一句话的招式；整段用的那种要去面板里拿
    const moves = playbook ? (await read($, playbooks)).filter(p => !isWhole(p) && !p.isManual) : []
    void (async () => {
      // 增强正在跑的时候不动它的状态，不然「取消」按钮会被这边冲掉
      await update($, busy, b => b ?? 'suggesting')
      try {
        const r = await $.model.complete({
          model: 'haiku',
          system: [SUGGEST_SYSTEM, moves.length ? suggestPlaybooks(moves) : ''].filter(Boolean).join('\n'),
          prompt: `用户上一条请求：\n${clip(lastPrompt, 1500)}\n\n助手的回复：\n${clip(e.answer, 4000)}`,
          maxTokens: 100,
        })
        if (r.isAnswered) {
          const lines = r.text.trim().split('\n').map(l => l.trim()).filter(Boolean)
          const line = (lines[0] ?? '').replace(/^["“「]|["”」]$/g, '')
          // 第二行"招式：名称"是模型明说要用的那一招；只认清单里有的名字，不从建议的文字里猜
          const named = /^招式[:：]\s*(.+)$/.exec(lines[1] ?? '')?.[1]?.trim()
          const hit = named ? moves.find(p => p.name === named) : undefined
          // 末尾带上 ++招式名：Tab 采用后回车会先按这招展开成完整提示词，再回车才发送
          const s = hit ? `${line} ++${hit.name}` : line
          await update($, suggestion, () => s)
          const shown = await $.prompt.suggest({ text: s })
          await update($, tabOk, () => shown?.isShown !== false)
        }
      } finally {
        await update($, busy, b => (b === 'suggesting' ? null : b))
      }
    })()
    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const width = e.viewport?.columns ?? 0
    // 只转告终端的宽度：桌面端、网页端的视口和状态栏不是一回事。
    // 没写成（临时目录不让写）不影响别的：状态栏拿不到宽度时按最窄的排法显示。下次宽度变了再试
    if (width && e.surface === 'terminal') void shareWidth($, width).catch(() => {})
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
    const rd = await read($, ready)
    const canTab = await read($, tabOk)
    const open = await read($, isOpen)
    // 设置行里开关后面那句说明的宽度
    const hintW = Math.max(10, cols - 24)
    const card = await read($, wrap)
    // 收工卡：等你定的事（数字键直接选），文件一排；放不下的文件收成 +N
    const room = Math.max(20, cols - 10)
    const shownAsks = card?.asks.slice(0, MAX_ASKS) ?? []
    const moreAsks = (card?.asks.length ?? 0) - shownAsks.length
    const askLabels = shownAsks.map((ask, i) => `${i + 1} ${askLabel(ask)}`)
    // 一行放得下就排一行；放不下就一条一行，不把要你拍板的话截成半句
    const asksInRow = fitCount(askLabels, room) === askLabels.length
    const fileLabels = card?.files.map(f => clipW(f.label, 40)) ?? []
    const shownFiles = fitCount(fileLabels, room - (card?.hasDiff ? 12 : 0) - 5)
    // 点了 +N：文件按宽度排成几行，一个都不藏
    const fileRows: number[][] = []
    if (card?.isAllFiles) {
      let from = 0
      while (from < fileLabels.length) {
        const n = Math.max(1, fitCount(fileLabels.slice(from), room))
        fileRows.push(fileLabels.slice(from, from + n).map((_, k) => from + k))
        from += n
      }
    }
    const toggleFiles = () => update($, wrap, w => (w ? { ...w, isAllFiles: !w.isAllFiles } : w))
    const wrapRows = card ? (
      <Box flexDirection="column">
        {shownAsks.length && asksInRow ? (
          <Box gap={1}>
            <Text color="yellow">等你定</Text>
            {shownAsks.map((ask, i) => (
              <Button key={`ask-${i}`} label={askLabels[i]!} hotkey={String(i + 1)} onPress={() => answerAsk($, ask)} />
            ))}
          </Box>
        ) : null}
        {shownAsks.length && !asksInRow
          ? shownAsks.map((ask, i) => (
              <Box gap={1}>
                <Text color="yellow">{i === 0 ? '等你定' : '      '}</Text>
                <Button key={`ask-${i}`} label={clipW(askLabels[i]!, room - 4)} hotkey={String(i + 1)} onPress={() => answerAsk($, ask)} />
              </Box>
            ))
          : null}
        {moreAsks > 0 ? <Text dimColor>       还有 {moreAsks} 条在回复里</Text> : null}
        {fileRows.map((row, r) => (
          <Box gap={1}>
            <Text dimColor>{r === 0 ? '文件  ' : '      '}</Text>
            {row.map(i => (
              <Button key={`file-${i}`} label={fileLabels[i]!} dimColor onPress={() => reveal($, card.files[i]!)} />
            ))}
          </Box>
        ))}
        {card.files.length || card.hasDiff ? (
          <Box gap={1}>
            <Text dimColor>{fileRows.length ? '      ' : '文件  '}</Text>
            {fileRows.length
              ? null
              : card.files.slice(0, shownFiles).map((f, i) => <Button key={`file-${i}`} label={fileLabels[i]!} dimColor onPress={() => reveal($, f)} />)}
            {fileRows.length ? (
              <Button key="files-more" label="收起" dimColor onPress={toggleFiles} />
            ) : card.files.length > shownFiles ? (
              <Button key="files-more" label={`+${card.files.length - shownFiles}`} hotkey="f" dimColor onPress={toggleFiles} />
            ) : null}
            {card.hasDiff ? <Button key="diff" label="看改动" hotkey="d" onPress={() => showDiff($)} /> : null}
          </Box>
        ) : null}
      </Box>
    ) : null

    const status =
      state === 'enhancing' ? (
        <Text color="yellow">✨ 正在增强…<Text dimColor>（最多 {ENHANCE_TIMEOUT_MS / 1000} 秒，可点取消）</Text></Text>
      ) : n ? (
        // 刚做完的事的回执排在"下一步"前面，不能被旧建议挡住
        <Text dimColor>{n}</Text>
      ) : s ? (
        <Text>
          <Text dimColor>下一步 </Text>
          {clipW(s, Math.max(20, cols - 20))}
          {canTab ? <Text dimColor> · Tab 采用</Text> : null}
        </Text>
      ) : null

    return (
      <Box flexDirection="column">
        {agentRows}
        {wrapRows}
        {status ? <Box>{status}</Box> : null}
        <Box gap={1}>
          {state === 'enhancing' ? (
            // 快捷键不用 e：增强中误按两下不该变成取消
            <Button key="cancel" label="取消" hotkey="c" onPress={() => enhancing?.abort()} />
          ) : (
            <Button key="enhance" label="✨ 增强" hotkey="e" onPress={async () => enhance($, await draftNow($))} />
          )}
          {u ? (
            <Button
              key="undo"
              label="撤销"
              hotkey="u"
              onPress={() => undoEnhance($, u)}
            />
          ) : null}
          {rd ? (
            <Button
              key="ready"
              label="用增强稿"
              hotkey="r"
              onPress={async () => {
                const current = (await $.prompt.read()).text
                if (!(await fillSlots($, rd)).isFilled) {
                  await update($, note, () => '输入框暂时不可写，增强稿还留着，稍后再点')
                  return
                }
                await update($, ready, () => null)
                await update($, undo, () => readyOriginal ?? (current.trim() || null))
                readyOriginal = null
                await update($, note, () => '已换上增强稿，检查后回车；不满意按撤销')
                pin($, '✨ 已换上增强稿 · 回车发送 · 不满意按 ctrl+x u 换回刚才的内容')
              }}
            />
          ) : null}
          <Button key="playbooks" label="招式库" hotkey="k" dimColor onPress={() => openPlaybooks($)} />
          <Button key="more" label={open ? '收起' : '设置'} hotkey="o" dimColor onPress={() => update($, isOpen, v => !v)} />
        </Box>
        {open ? (
          // 一行一个开关，后面写明它管什么：只有名字的开关，过几天就忘了是干嘛的
          <Box flexDirection="column">
            <Box gap={1}>
              <Button key="playbook" label={`自动挑招式 ${p.playbook ? '开' : '关'}`} hotkey="z" dimColor onPress={() => setPrefs($, { playbook: !p.playbook })} />
              <Text dimColor>{clipW('看上文判断你要什么，从招式库挑一招照着做（下一句起生效）', hintW)}</Text>
            </Box>
            <Box gap={1}>
              <Button key="suggest" label={`猜下一句 ${p.suggest ? '开' : '关'}`} hotkey="n" dimColor onPress={() => setPrefs($, { suggest: !p.suggest })} />
              <Text dimColor>{clipW('每次回复完，猜你接着要说什么，按 Tab 采用', hintW)}</Text>
            </Box>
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
    // 名字补齐到同一宽度，"何时用"那一列对齐，扫一眼就能找到
    const nameW = Math.max(0, ...list.map(p => widthOf(p.name)))
    const row = (p: Playbook, i: number) => (
      <Button key={`pick-${p.name}`} hotkey={PICK_KEYS[i]} plain onPress={() => usePlaybook($, p)}>
        {(PICK_KEYS[i] ? '' : '   ') + p.name + ' '.repeat(nameW - widthOf(p.name))} <Text dimColor>{clipW(`${isWhole(p) ? '整段用 · ' : p.isManual ? '只点名 · ' : ''}${p.when}`, Math.max(10, cols - nameW - 6))}</Text>
      </Button>
    )
    // 分组标题：自己攒的一组，自带的按分类各一组
    const titleOf = (p: Playbook) => (p.isOwn ? '我攒的' : p.group || '其他')

    return (
      <Box flexDirection="column">
        <Text dimColor>按前面的键或点一下。有草稿：按这一招改写草稿；没草稿：把这一招放进输入框，自己填【】。Esc 关闭。打字时在草稿末尾打 ++ 也能直接挑。</Text>
        {list.length === 0 ? <Text dimColor>招式库是空的。</Text> : null}
        {list.map((p, i) => (
          <Box flexDirection="column">
            {i === 0 || titleOf(list[i - 1]!) !== titleOf(p) ? <Text color="cyan">{titleOf(p)}</Text> : null}
            {row(p, i)}
          </Box>
        ))}
        <Button key="save" hotkey="0" plain onPress={() => savePlaybook($)}>
          <Text color="cyan">+ 把输入框里的草稿存成新招式</Text>
        </Button>
        <Text dimColor>看到好提示词（原文、截图、文章都行），也可以直接对 Claude 说"把这条存进招式库"。文件在 ~/{OWN_DIR}/。</Text>
        {bad.length ? <Text color="yellow">没读进来：{bad.join('；')}</Text> : null}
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
