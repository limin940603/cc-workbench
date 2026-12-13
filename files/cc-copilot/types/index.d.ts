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
  /** ++招式名 时也认的别的叫法 */
  aliases: string[]
  body: string
  /** 用户自己攒的（否则是插件自带的） */
  isOwn: boolean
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
      /** 设置行是否展开；默认收起，栏里只留「增强」 */
      isOpen: boolean
    }
  }
}
