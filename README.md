# Agent Memory Engine 🧠

> **零云服务器成本 · 基于 GitHub 私有库的多电脑、多端 AI Agent 长期记忆同步与上下文省流引擎**
> （本仓库仅包含通用同步引擎、密钥拦截器与多端挂载工具，**不含任何个人或云端记忆数据**。）

## 解决什么痛点？

1. **多电脑 + 多客户端记忆割裂**：在公司电脑和家里笔记本上同时使用 **OpenCode、Codex、Antigravity (Agy)、WorkBuddy** 等多个客户端时，踩坑经验、个人规范与 Skills 分散在各个隐藏目录中无法互通。
2. **后台定时任务“黑盒挂死”无感知**：传统定时脚本一旦遇到网络波动或 Git 冲突就会静默停摆。本引擎提供**实时心跳面板、Windows 原生桌面弹窗通知、双击可视化控制台**，以及随时一键 `pause` / `resume` 能力。
3. **记忆膨胀烧光 Token 额度**：采用 **“≤2KB 常驻热索引 + 冷知识库按需检索”** 双层架构，配合 **`context-mode`**（本地沙箱 + SQLite FTS5 全文检索），将工具输出与长文档上下文消耗降低 **95%~99%**。
4. **明文密钥意外上传风险**：内置 Pre-commit 密钥安全门禁，自动拦截 `sk-`、`ghp_`、`AIza`、`AKID`、`auth.json`、`models.json`、`*.sqlite` 等敏感内容并弹窗告警。

---

## 架构总览

```text
                ┌──────────────────────────────────────────┐
                │   GitHub Private Repo (如 AIMemory)       │
                │   ├── shared/ (跨电脑 + 跨四端唯一真源)    │
                │   └── devices/{home-laptop, work-pc}/    │
                └────────────────────▲─────────────────────┘
                                     │ 定时静默同步 + 冲突自愈 + 密钥扫描门禁
                                     │ Windows Toast 桌面通知 + 随时开关控制台
                ┌────────────────────▼─────────────────────┐
                │        agent-memory-engine (mem-sync)    │
                └───┬───────────┬────────────┬─────────┬───┘
                    │           │            │         │
             Directory Junctions + 受管热记忆区块 + Context-Mode 省流
                    ▼           ▼            ▼         ▼
               [OpenCode]    [Codex]       [Agy]   [WorkBuddy]
```

---

## 快速上手

### 环境要求
- Windows 10 / 11（计划任务与原生 Toast 弹窗支持）
- `Git >= 2.30`
- `Node.js >= 22.0`（若需启用 `context-mode` 沙箱省流，建议 `Node.js >= 24.15.0`）

### 1. 安装引擎与省流插件
```powershell
npm i -g context-mode
context-mode setup --yes

git clone https://github.com/TangLight/agent-memory-engine.git
cd agent-memory-engine
npm link
```

### 2. 绑定你的私有记忆资产库并启动定时同步
```powershell
mem-sync init --repo F:\GitHub\AIMemory --device home-laptop --interval 10
```

---

## 随时感知与随时开关（日常命令）

除了在任意终端运行 `mem-sync`，你也可以直接双击项目目录下的 **`记忆同步控制台.bat`** 打开交互式可视化面板。

| 命令 | 作用 |
| :--- | :--- |
| `mem-sync status` | 查看定时任务状态、最近心跳、待同步变更、热记忆省流占比与最近 5 次同步记录 |
| `mem-sync now` | 立即执行一次：四端新 Skill 自动收割 → 密钥安全扫描 → Git 拉取/提交/推送 |
| `mem-sync pause` | **随时暂停**后台定时同步任务（并弹出桌面通知确认） |
| `mem-sync resume` | **随时开启/恢复**后台定时同步任务 |
| `mem-sync panel` | 打开交互式菜单控制台 |
| `mem-sync doctor` | 全量自检（Git 连通性 / 密钥门禁 / 四端挂载健康度 / Context-Mode 状态） |
| `mem-sync optimize` | 校验 `context-mode` 多端钩子并输出热/冷记忆 Token 省流报告 |
| `mem-sync logs` | 查看后台同步详细日志 |
| `mem-sync config --notify changes\|errors\|silent` | 切换桌面弹窗策略（每次有记忆上传时提醒 / 仅异常中断时提醒 / 完全静默） |

---

## 第二台电脑（如公司电脑）如何接入？

详见 [`templates/work-pc-onboarding.md`](./templates/work-pc-onboarding.md)，仅需 3 条命令即可接入同一套共享记忆网络。

## 运行测试
```powershell
npm test
```

## License
[MIT](./LICENSE)
