export type Busy = 'enhancing' | 'suggesting' | null
export type Style = 'structured' | 'concise' | 'technical' | 'creative'

export type Prefs = {
  /** 增强提示词的风格 */
  style: Style
  /** 每轮结束后是否生成"下一步"建议 */
  suggest: boolean
  /** 增强和建议是否先判断任务所属领域，按该领域行家的标准来写 */
  expert: boolean
  /** 增强时是否自动从招式库里挑对得上的招式融进去 */
  playbook: boolean
}

/** 一条招式：攒下来的一段好提示词 */
export type Playbook = {
  name: string
  /** 什么情况下用；自动匹配和"下一步"提醒都看它 */
  when: string
  /** 面板里归到哪一组（写代码、想清楚、做内容…）；没写是空串 */
  group: string
  /** ++招式名 时也认的别的叫法 */
  aliases: string[]
  body: string
  /** 用户自己攒的（否则是插件自带的） */
  isOwn: boolean
  /** 整段用：不参与自动匹配，点名时原样放进输入框，不交给模型改写 */
  isWhole: boolean
  /** 只点名：不参与自动匹配和"下一步"提醒，点名时照常改写 */
  isManual: boolean
}

/** 一个子代理的工作记录：派了什么、做到哪、回报了什么 */
export type AgentTrack = {
  id: string
  type: string
  description: string
  isDone: boolean
  /** 主对话派给它的任务原文 */
  brief: string | null
  /** 已执行的工具调用次数 */
  steps: number
  /** 最近几步在做什么，新的在后 */
  recent: string[]
  /** 它交回的最终报告 */
  answer: string | null
  startedAt: number
  endedAt: number | null
}

/** 收工卡上的一个文件或文件夹 */
export type WrapFile = {
  path: string
  /** 按钮上显示的名字；文件夹以 / 结尾 */
  label: string
  isDir: boolean
}

/** 收工卡：上一条回复里等用户定的事、产出的文件 */
export type Wrap = {
  asks: string[]
  files: WrapFile[]
  /** 能不能用图形窗口看这一轮的改动（在 cmux 里才行） */
  hasDiff: boolean
  /** 一排放不下时，点了 +N 把文件全摊开 */
  isAllFiles?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'cc-copilot': {
      suggestion: string | null
      busy: Busy
      undo: string | null
      note: string | null
      prefs: Prefs
      agents: AgentTrack[]
      /** 上次读到的招式库，自己攒的在前 */
      playbooks: Playbook[]
      /** 招式库目录里格式不对、没读进来的文件名 */
      skipped: string[]
      /** 备好了但没写进输入框的增强稿（增强期间用户自己改了输入框） */
      ready: string | null
      /** "下一步"有没有真的显示成输入框里的灰字 */
      tabOk: boolean
      /** 上一条回复的收工卡；没有可点的东西时是 null */
      wrap: Wrap | null
      /** 设置行是否展开；默认收起，栏里只留「增强」 */
      isOpen: boolean
    }
  }
}
