# Claude Code 工作台 · cc-workbench

给 Claude Code 装上一块"仪表盘"和一个"副驾"：一眼看清额度和进度，发送前顺手把话说清楚，子代理在干什么也看得见。Windows、macOS 一键安装，可随时一键卸载。

```
Opus 5.5 · medium │ my-project · main │ 上下文 ██░░░ 42% │ 本周 ██░░░ 34% 12/17 11:00重置
1h 30m │ 2 个提交没推 · 3 处没提交 +120 -30 │ ● 后台 1 个在跑 │ Bash ✗3 │ 1 CLAUDE.md · 2 MCPs · 1 钩子
● Bash uv pip install -r requirements.txt 1m 20s
```

## 装了什么

| 组件 | 作用 |
| --- | --- |
| **状态栏** | 平时只占两行。第 1 行：模型和推理强度、项目和分支、上下文、本周额度（60% 变黄、80% 变红）；5 小时额度用到 70% 才出现。第 2 行回答"有没有东西没收尾"：时长、几个提交没推、几处没提交、几个后台命令还在跑、失败过的工具（没失败的不显示）、配置数。窗口窄了自动省略次要的，数字始终在。正在跑的命令和子代理另起一行，写明已经等了多久 |
| **助手栏**（输入框正上方） | `✨ 增强`：把草稿改写成清楚的指令，写法按草稿是写代码、做内容、出方案还是提问自动定，会参考最近几轮对话、这几轮读写过的文件和跑过的命令、项目 `CLAUDE.md` 开头，完成后写明参考了什么，可撤销，进行中可取消（60 秒超时）。**招式库**：攒下来的好提示词（自带 40 条，可以自己加），增强时自动挑对得上的一招融进草稿，也可以点名用。**收工卡**：回复里"等你定"的几条和"产出物"里的文件，做成输入框上方能点的按钮（点决定项是把"关于「…」："放进输入框，点文件是在访达里选中）。每轮结束后给一句"下一步"建议，按 Tab 采用；子代理实时进度和「子代理」面板（派单原文、最近动作、回报） |
| **环境清单** | 每次开会话把本机已装的工具、版本和镜像告诉 Claude，让它先复用、少重复安装 |
| **执行方式规则** | 写进 `~/.claude/CLAUDE.md` 的一小节：长下载要报进度、卡住就换源、同一做法失败两次就换思路、互不依赖的事并行做 |

不按任何按钮时，助手栏不会改动你发出的内容。「自动挑招式」开着时，Claude 会按上下文自己选用一招的做法，用了会说一句"按「某某」做的"；不想要就关掉。换模型和推理强度用 Claude Code 自带的 `/model`。

## 安装

先装好 [Node.js](https://nodejs.org) 18 或更新版本和 Claude Code，然后到 [Releases](../../releases) 下载对应系统的安装包：

| 系统 | 下载 | 安装 |
| --- | --- | --- |
| Windows | `cc-workbench-<版本>-windows.zip` | 解压，双击 `install.cmd` |
| macOS | `cc-workbench-<版本>-macos.zip` | 解压，右键 `install.command` →「打开」（第一次需要这样绕过系统提示） |

装完重开 Claude Code，或在会话里输入 `/clear`。两个系统的详细说明和常见问题见 [Windows](docs/windows.md) / [macOS](docs/macos.md)。

也可以用命令行（两个系统通用）：

```bash
git clone https://github.com/limin940603/cc-workbench.git
cd cc-workbench
node install.js --title "我的工作台"   # --title 可省略，不设就不显示标题
```

安装器可以重复运行（就是更新），改 `settings.json` 和 `CLAUDE.md` 之前会先备份到 `~/.claude/backups/`，你原有的其他配置原样保留。安装后它也会出现在 Claude 的技能里，以后直接对 Claude 说"更新工作台"即可。

## 使用

**助手栏**：用鼠标点按钮；或按 `ctrl+x` 再按 `tab` 选中这一栏，然后按字母：

| 键 | 作用 | 键 | 作用 |
| --- | --- | --- | --- |
| `e` | 增强草稿 | `u` | 撤销增强 |
| `o` | 展开 / 收起设置行 | `a` | 打开子代理面板 |
| `k` | 打开招式库面板 | | |

设置行展开后有两个开关：`z` 自动挑招式（看上文判断你要什么，从招式库挑一招照着做；直接回车和点增强都管用，开关改了下一句起生效）；`n` 猜下一句（每次回复完，猜你接着要说什么，按 Tab 采用）。

**打字时不用离开输入框**：

| 输入 | 作用 |
| --- | --- |
| 草稿末尾 `++` 回车 | 这条不会发出去，而是增强后放回输入框给你确认 |
| 草稿末尾打 `++` | 弹出招式清单，接着打字筛选（名字、别名、用途都能搜），选中后回车就按这一招改写 |
| 草稿末尾 `++?` 回车 | 打开招式库面板慢慢挑 |
| `ctrl+x` 再按 `e` / `k` / `u` | 增强（再按一次取消）／打开招式库／换回增强前的原稿 |
| 增强完末尾加 `--` 回车 | 同样是换回原稿 |

`c++`、`i++` 这类正文不会被当成标记。改写结果里要你补的地方会标成【待补充：…】并高亮，光标停在第一处；没填就回车会先提醒一次。也可以输入 `/playbooks`、`/subagents` 打开两个面板。

**收工卡**：一轮结束后，如果回复里有"等你定"（或"待确认""需要你确认"）的事，或"产出物"下面的本机路径，输入框上方会多出两排按钮。小标题加清单、一行写完的（"**等你定**：要不要登录。"）都认。选中助手栏后按数字键就是答复第几条，"关于「…」："接在输入框现有内容后面；文件按钮在访达（资源管理器）里选中那个文件，文件夹直接打开（应用包只选中）；一排放不下点 `+N` 展开；这一轮用写文件、改文件的工具写成功的文件也会列上。取不到就不显示，不调模型。为了让它取得到，插件在系统提示词里加了两句收尾写法的约定（要拍板的事列在「等你定」下，文件列在「产出物」下）。

**在 cmux 里用**：每个会话在左侧栏多一行"等你定 3 件 / 等你回复 / 已回复 + 一句话"，不用点进去就知道哪个窗口在等你；这一轮动过文件时收工卡上还有「看改动」，在 cmux 的图形窗口里看对比。不在 cmux 里时这两样自动不出现。

**招式库**：一招就是一段好用的提示词，存成一个 `.md`。自带的在插件里（根因排查、第一性原理、对抗式审查、审美把关、客户方案、短视频口播、接着推进、查进度、返工重做等 40 条）；你自己攒的放 `~/.claude/cc-playbooks/`，格式见那里的 `_说明.md`，存进去马上生效。最省事的存法是直接对 Claude 说"把这条存进招式库"，把原文或截图给它。输入框里已经写好的一段，也可以在招式库面板里点「把输入框里的草稿存成新招式」。

**可调项**（写在 `~/.claude/settings.json` 的 `env` 里）：

| 变量 | 作用 |
| --- | --- |
| `CC_STATUS_TITLE` | 状态栏标题，安装时用 `--title` 设置最方便；不设就不显示 |
| `CC_STATUS_SHOW_ACCOUNT=1` | 显示打码后的账号和套餐（默认不显示） |
| `CC_STATUS_SHOW_5H=1` | 5 小时额度一直显示（默认用到 70% 才出现） |
| `CC_STATUS_SHOW_SESSION=1` | 显示会话名（Claude Code 自动起的那个标题，默认不显示） |
| `CC_STATUS_COLUMNS` | 手动指定窗口宽度。一般不用设：助手栏会把宽度转告状态栏，没装助手栏时按 80 列排 |

## 卸载

Windows 双击 `uninstall.cmd`，macOS 打开 `uninstall.command`，或运行 `node install.js --uninstall`。只移除本工具写入的文件和配置项，其余设置不动。

## 隐私与费用

- 状态栏只在本机读取 Claude Code 的会话记录和 `~/.claude.json`（套餐名称、打码后的邮箱），不联网、不上传。
- 「增强」调用一次 Sonnet，"下一步"建议每轮调用一次 Haiku，走的都是你自己的 Claude Code 登录，计入你的额度。招式自动匹配开着时，增强会把招式清单一起发过去（几千字，连着用时走缓存）。它还会往每个会话的系统提示词里加一份招式目录（约三四千字，走缓存），选中哪招再读那一个文件；安装时会在 `settings.json` 里放行这两个招式目录的读取，别的目录不放行。不需要时在设置行里把「猜下一句」或「自动挑招式」关掉即可。

## 已知限制

- 助手栏依赖 Claude Code **2.1.287 或更新版本**的函数钩子插件接口。这个接口还在早期阶段，Claude Code 升级后可能需要跟着更新；版本不够时安装器会提示，状态栏等其他功能不受影响。
- macOS 的安装、更新、卸载流程已在自动测试里模拟验证，**作者还没在 Mac 真机上跑过**。遇到问题欢迎提 Issue，附上安装输出。
- 子代理面板只记录插件加载之后派出的子代理，看不到子代理的逐字思考。要看完整过程，在输入框为空时按 `←` 选中它（Claude Code 自带功能）。

## 开发

```bash
node --test tests/*.test.js              # 安装器和状态栏：Windows / 模拟 macOS 的安装、升级、卸载
claude plugin test files/cc-copilot      # 助手栏插件
node release/build.js                    # 在 dist/ 生成两个安装包
```

项目零依赖，只需要 Node.js。

## 许可

[MIT](LICENSE)

---

**English summary** — cc-workbench adds a compact two-line status line (model, project and branch, context and weekly quota, tool stats; adapts to the terminal width), an assistant bar above the prompt (prompt enhancement with undo, a library of reusable prompt "playbooks" that are matched automatically or picked by typing `++`, next-step suggestions, live subagent progress), a session-start inventory of installed tools, and a short set of execution rules to `CLAUDE.md`. One-click install and uninstall on Windows and macOS; requires Node.js 18+ and Claude Code 2.1.287+ for the assistant bar. UI text is in Chinese.
