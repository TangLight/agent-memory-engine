# 新电脑（如公司电脑 `work-pc`）3 步接入指南

在一台新电脑上接入你现有的 GitHub 长期记忆网络，只需 3 分钟：

## 第 1 步：安装省流插件与克隆两个仓库
确认本机已装好 `Git` 和 `Node.js >= 24.15.0`：

```powershell
# 1. 安装本地 99% 上下文省流引擎
npm i -g context-mode
context-mode setup --yes

# 2. 克隆公开的记忆引擎 + 私有的记忆资产库
cd F:\GitHub   # 或公司电脑的任意工作目录，如 D:\GitHub
git clone https://github.com/<你的GitHub用户名>/agent-memory-engine.git
git clone https://github.com/<你的GitHub用户名>/AIMemory.git
```

## 第 2 步：全局注册 `mem-sync` 并一键挂载本机多端
```powershell
cd agent-memory-engine
npm link

# 绑定记忆资产库，将设备标识设为 work-pc，自动打通本机 OpenCode / Codex / Agy / WorkBuddy 并启动定时同步
mem-sync init --repo ../AIMemory --device work-pc --interval 10
```

## 第 3 步：验证健康状态
```powershell
mem-sync doctor
mem-sync status
```

## 公司电脑合规与隔离建议
1. **公司内部敏感业务代码/密钥绝不写入 `AIMemory`**：公司特定业务架构请写在该业务项目根目录自己的 `AGENTS.md`（不进个人 GitHub）。
2. **专属客户端脚本分开存放**：公司电脑专属脚本放 `AIMemory/devices/work-pc/`，不会影响家里笔记本 `devices/home-laptop/`。
3. **内置门禁兜底**：`mem-sync` 每次提交前都会自动扫描全库，一旦发现疑似 `sk-`、`AKID`、`ghp_`、`apiKey` 等明文密钥会立即阻断上传并弹窗告警。
