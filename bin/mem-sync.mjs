#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import {
  CONFIG_PATH,
  LOG_PATH,
  loadConfig,
  loadStatus,
  saveConfig
} from '../src/config.mjs';
import { linkAllClients } from '../src/client-linker.mjs';
import { getGitRepoStatus, runSyncCycle } from '../src/git-sync.mjs';
import { sendDesktopNotification } from '../src/notifier.mjs';
import {
  analyzeMemoryFootprint,
  checkContextModeHealth,
  ensureContextModeSetup
} from '../src/optimizer.mjs';
import {
  getScheduledTaskStatus,
  installScheduledTask,
  pauseScheduledTask,
  resumeScheduledTask,
  uninstallScheduledTask
} from '../src/scheduler.mjs';
import { scanDirectoryForSecrets } from '../src/secret-scanner.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { cmd: positional[0] || 'status', positional, flags };
}

function formatTimeAgo(isoStr) {
  if (!isoStr) return '从未';
  const diffSec = Math.floor((Date.now() - new Date(isoStr).getTime()) / 1000);
  if (Number.isNaN(diffSec)) return isoStr;
  if (diffSec < 60) return `${diffSec} 秒前 (${new Date(isoStr).toLocaleTimeString('zh-CN', { hour12: false })})`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前 (${new Date(isoStr).toLocaleTimeString('zh-CN', { hour12: false })})`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前 (${new Date(isoStr).toLocaleString('zh-CN', { hour12: false })})`;
  return new Date(isoStr).toLocaleString('zh-CN', { hour12: false });
}

function printStatus() {
  const cfg = loadConfig();
  const st = loadStatus();
  const task = getScheduledTaskStatus();
  const gitSt = getGitRepoStatus(cfg.memoryRepoPath, cfg.branch);
  const foot = analyzeMemoryFootprint(cfg.memoryRepoPath, cfg.hotMemoryBudgetBytes);

  let badge = '⚪ 未初始化';
  if (task.installed && (task.state === 'Ready' || task.state === 'Running')) {
    badge = st.lastError ? '🔴 运行中但最近一次同步异常' : '🟢 定时同步运行中';
  } else if (task.installed && task.state === 'Disabled') {
    badge = '⏸️ 定时同步已暂停';
  } else if (st.state === 'ERROR' || st.state.endsWith('_ERROR') || st.state === 'BLOCKED_SECRET') {
    badge = `🔴 异常 (${st.state})`;
  }

  // Heartbeat staleness alert
  let staleWarning = '';
  if (task.installed && task.state === 'Ready' && st.lastHeartbeatAt) {
    const minsSinceHeartbeat = (Date.now() - new Date(st.lastHeartbeatAt).getTime()) / 60000;
    const threshold = (cfg.intervalMinutes || 10) * 2.5;
    if (minsSinceHeartbeat > threshold) {
      staleWarning = `⚠️ 心跳超时提醒：距离上次心跳已过 ${Math.floor(minsSinceHeartbeat)} 分钟（预期每 ${cfg.intervalMinutes} 分钟一次）`;
    }
  }

  console.log('======================================================================');
  console.log(' 🧠 Agent Memory Engine · 多端记忆同步与上下文省流状态面板');
  console.log('======================================================================');
  console.log(` 总体状态   : ${badge}`);
  if (staleWarning) console.log(` ${staleWarning}`);
  console.log(` 当前设备   : ${cfg.deviceId}  |  通知模式: ${cfg.notifyMode}`);
  console.log(` 记忆仓库   : ${cfg.memoryRepoPath || '(尚未配置，请运行 mem-sync init)'}`);
  if (gitSt.initialized) {
    console.log(` Git 远端   : ${gitSt.remoteUrl || '(未绑定远端)'}`);
    console.log(` Git 状态   : 待提交变更 ${gitSt.dirtyCount} 个 | 待上传提交 ${gitSt.ahead} 个 | 待拉取提交 ${gitSt.behind} 个`);
    console.log(` 最新提交   : ${gitSt.lastCommit}`);
  }
  console.log('----------------------------------------------------------------------');
  console.log(
    ` 计划任务   : ${
      task.installed
        ? `${task.state} (每 ${cfg.intervalMinutes} 分钟) | 下次运行: ${
            task.nextRunTime ? new Date(task.nextRunTime).toLocaleString('zh-CN', { hour12: false }) : '未知'
          }`
        : '未安装'
    }`
  );
  console.log(` 最近心跳   : ${formatTimeAgo(st.lastHeartbeatAt)}`);
  console.log(` 最近上传   : ${formatTimeAgo(st.lastPushAt)}`);
  console.log(` 最近结果   : ${st.lastResult}`);
  if (st.lastError) {
    console.log(` 告警详情   : ⚠️ ${st.lastError}`);
  }
  if (foot) {
    console.log('----------------------------------------------------------------------');
    console.log(
      ` 上下文省流 : 常驻热索引 ${foot.hotBytes} B / ${foot.budgetBytes} B (约 ${foot.estHotTokens} tokens) ${
        foot.withinBudget ? '✅ 极速轻量' : '⚠️ 超预算'
      }`
    );
    console.log(
      ` 冷记忆资产 : ${foot.coldFiles} 篇文档 (${(foot.coldBytes / 1024).toFixed(1)} KB，平时 0 Token 占用，省流 ${foot.savedRatioPercent}%)`
    );
    console.log(` 共享 Skills: ${foot.skillCount} 个跨端通用技能已挂载`);
  }
  console.log('----------------------------------------------------------------------');
  console.log(' 最近 5 次事件记录:');
  const hist = (st.history || []).slice(0, 5);
  if (hist.length === 0) {
    console.log('   (暂无历史事件)');
  } else {
    for (const h of hist) {
      const t = new Date(h.time).toLocaleString('zh-CN', { hour12: false });
      console.log(`   [${t}] [${h.type}] ${h.summary}`);
    }
  }
  console.log('======================================================================');
  console.log(' 快捷控制: mem-sync now (立即同步) | mem-sync pause (暂停) | mem-sync resume (开启)');
}

function runDoctor() {
  const cfg = loadConfig();
  console.log('🔍 正在执行 Agent 记忆引擎与上下文省流全量自检...\n');

  console.log(`[1/5] 配置文件检查: ${fs.existsSync(CONFIG_PATH) ? '✅ ' + CONFIG_PATH : '❌ 未初始化'}`);

  const gitSt = getGitRepoStatus(cfg.memoryRepoPath, cfg.branch);
  console.log(
    `[2/5] 记忆仓库检查: ${
      gitSt.initialized ? `✅ ${cfg.memoryRepoPath} (origin: ${gitSt.remoteUrl || '无'})` : '❌ 未找到 Git 仓库'
    }`
  );

  if (cfg.memoryRepoPath && fs.existsSync(cfg.memoryRepoPath)) {
    const secrets = scanDirectoryForSecrets(cfg.memoryRepoPath);
    console.log(
      `[3/5] 密钥安全扫描: ${
        secrets.length === 0
          ? '✅ 0 个明文密钥泄漏风险'
          : `❌ 发现 ${secrets.length} 处疑似敏感信息 (${secrets[0].file}:${secrets[0].line})`
      }`
    );

    const linkRes = linkAllClients(cfg);
    const activeClients = Object.entries(linkRes)
      .filter(([, v]) => v.detected)
      .map(([k, v]) => `${k}(${v.healthy ? (Array.isArray(v.healthy) ? v.healthy.length + ' skills' : 'ok') : 'linked'})`);
    console.log(`[4/5] 本机多端挂载: ✅ 已连通 [${activeClients.join(', ')}]`);
  }

  const ctxHealth = checkContextModeHealth();
  if (ctxHealth.installed) {
    const summary = ctxHealth.agents.map(a => `${a.agent}:${a.status}`).join(', ');
    console.log(`[5/5] Context-Mode 省流引擎: ✅ 已就绪 (${summary})`);
  } else {
    console.log('[5/5] Context-Mode 省流引擎: ⚠️ 未检测到，可运行 mem-sync optimize 一键修复');
  }
}

async function runInteractivePanel() {
  const rl = readline.createInterface({ input, output });
  try {
    while (true) {
      printStatus();
      console.log('\n请选择操作:');
      console.log('  [1] 立即执行一次全量记忆同步 (mem-sync now)');
      console.log('  [2] 暂停后台定时同步 (mem-sync pause)');
      console.log('  [3] 开启/恢复后台定时同步 (mem-sync resume)');
      console.log('  [4] 全量健康自检与修复四端挂载 (mem-sync doctor)');
      console.log('  [5] 查看最近 30 行同步日志 (mem-sync logs)');
      console.log('  [6] 发送测试桌面通知弹窗 (mem-sync notify-test)');
      console.log('  [0] 退出控制台');
      const ans = (await rl.question('\n输入编号并回车 > ')).trim();
      console.log('');

      if (ans === '0' || ans.toLowerCase() === 'q') break;
      const cfg = loadConfig();

      if (ans === '1') {
        const res = runSyncCycle(cfg);
        console.log(res.ok ? `✅ ${res.summary}` : `❌ 同步失败: ${res.error}`);
      } else if (ans === '2') {
        pauseScheduledTask(cfg.memoryRepoPath, true);
        console.log('⏸️ 定时同步已暂停。');
      } else if (ans === '3') {
        const t = getScheduledTaskStatus();
        if (!t.installed) {
          installScheduledTask(cfg.intervalMinutes, cfg.memoryRepoPath);
        } else {
          resumeScheduledTask(cfg.memoryRepoPath, true);
        }
        console.log('▶️ 定时同步已开启。');
      } else if (ans === '4') {
        runDoctor();
      } else if (ans === '5') {
        if (fs.existsSync(LOG_PATH)) {
          const lines = fs.readFileSync(LOG_PATH, 'utf8').trim().split('\n').slice(-30);
          console.log(lines.join('\n'));
        } else {
          console.log('(暂无日志文件)');
        }
      } else if (ans === '6') {
        sendDesktopNotification('🔔 AI 记忆引擎通知测试', '桌面通知正常！当同步异常或记忆上传时你会收到提醒。', 'info');
        console.log('✅ 已发送 Windows 桌面通知。');
      }
      await rl.question('\n按回车键返回面板...');
      console.clear();
    }
  } finally {
    rl.close();
  }
}

function printHelp() {
  console.log(`用法: mem-sync <命令> [选项]

核心命令:
  status                         查看定时任务状态、最近同步记录、省流指标与异常告警 (默认)
  now                            立即合并本机四端资产、扫描密钥并与 GitHub 同步一次
  pause                          随时暂停 Windows 后台定时同步任务
  resume                         随时恢复/开启 Windows 后台定时同步任务
  panel                          打开交互式可视化控制面板
  link                           检查并修复本机四端 (OpenCode/Codex/Agy/WorkBuddy) 共享挂载
  doctor                         执行全量自检（Git / 密钥门禁 / 四端联接 / Context-Mode 省流）
  optimize                       配置并校验 Context-Mode 上下文省流与热记忆体积预算
  logs [--lines 40]              查看后台定时同步日志
  notify-test                    测试 Windows 原生桌面通知弹窗
  init --repo <路径> [--device <设备名>] [--interval <分钟>]
                                 初始化绑定记忆资产仓库、挂载多端并开启定时同步
  config [--notify changes|errors|silent] [--interval <分钟>]
                                 修改通知提醒策略或同步间隔
  uninstall-task                 移除 Windows 计划任务
`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'help' || flags.help || flags.h) {
    printHelp();
    return;
  }

  if (cmd === 'init') {
    const cur = loadConfig();
    const repo = flags.repo ? path.resolve(String(flags.repo)) : cur.memoryRepoPath;
    if (!repo || !fs.existsSync(repo)) {
      console.error('❌ 请通过 --repo <AIMemory路径> 指定有效的记忆仓库目录');
      process.exit(1);
    }
    const next = saveConfig({
      ...cur,
      memoryRepoPath: repo,
      deviceId: flags.device ? String(flags.device) : cur.deviceId,
      intervalMinutes: flags.interval ? Number(flags.interval) : cur.intervalMinutes,
      notifyMode: flags.notify ? String(flags.notify) : cur.notifyMode
    });
    console.log(`✅ 已保存引擎配置: 设备=${next.deviceId}, 仓库=${next.memoryRepoPath}`);

    const linkRes = linkAllClients(next);
    console.log('✅ 已打通本机多端共享记忆与 Skills 挂载:');
    for (const [k, v] of Object.entries(linkRes)) {
      if (v.detected) {
        const count = Array.isArray(v.healthy) ? v.healthy.length + (v.linked?.length || 0) : '已绑定';
        console.log(`   - ${k}: 已就绪 (${count})`);
      }
    }

    if (flags['no-task'] !== true) {
      installScheduledTask(next.intervalMinutes, next.memoryRepoPath);
      console.log(`✅ 已注册并启动后台无窗定时任务 (每 ${next.intervalMinutes} 分钟自动同步一次)`);
    }
    return;
  }

  if (cmd === 'status') {
    printStatus();
    return;
  }

  if (cmd === 'now') {
    const cfg = loadConfig();
    const res = runSyncCycle(cfg, { silentToast: Boolean(flags['no-toast']) });
    if (!flags.auto) {
      if (res.ok) {
        console.log(`✅ ${res.summary}`);
        if (res.hotMemWarning) console.log(`⚠️ ${res.hotMemWarning}`);
      } else {
        console.error(`❌ 同步中断 [${res.stage}]: ${res.error}`);
        process.exit(1);
      }
    }
    return;
  }

  if (cmd === 'pause') {
    const cfg = loadConfig();
    pauseScheduledTask(cfg.memoryRepoPath, !flags['no-toast']);
    console.log('⏸️ 已暂停后台定时同步任务。随时可运行 `mem-sync resume` 恢复。');
    return;
  }

  if (cmd === 'resume') {
    const cfg = loadConfig();
    const t = getScheduledTaskStatus();
    if (!t.installed) {
      installScheduledTask(cfg.intervalMinutes, cfg.memoryRepoPath);
    } else {
      resumeScheduledTask(cfg.memoryRepoPath, !flags['no-toast']);
    }
    console.log(`▶️ 已恢复后台定时同步任务（每 ${cfg.intervalMinutes} 分钟自动巡检并同步至 GitHub）。`);
    return;
  }

  if (cmd === 'install-task') {
    const cfg = loadConfig();
    const mins = flags.interval ? Number(flags.interval) : cfg.intervalMinutes;
    if (flags.interval) saveConfig({ ...cfg, intervalMinutes: mins });
    installScheduledTask(mins, cfg.memoryRepoPath);
    console.log(`✅ 已安装并启用定时同步任务 (每 ${mins} 分钟一次)`);
    return;
  }

  if (cmd === 'uninstall-task') {
    const cfg = loadConfig();
    uninstallScheduledTask(cfg.memoryRepoPath);
    console.log('🗑️ 已移除 Windows 定时同步任务。');
    return;
  }

  if (cmd === 'link') {
    const cfg = loadConfig();
    const res = linkAllClients(cfg);
    console.log('✅ 多端共享挂载巡检与修复完成:');
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'doctor') {
    runDoctor();
    return;
  }

  if (cmd === 'optimize') {
    const cfg = loadConfig();
    console.log('⚡ 正在校验并优化 Context-Mode 上下文省流引擎...');
    const setupRes = ensureContextModeSetup();
    console.log(setupRes.ok ? '✅ Context-Mode 多端沙箱与钩子校验通过' : `⚠️ Context-Mode 输出:\n${setupRes.output}`);
    const foot = analyzeMemoryFootprint(cfg.memoryRepoPath, cfg.hotMemoryBudgetBytes);
    if (foot) {
      console.log(
        `📊 记忆分层省流报告: 常驻热记忆仅占 ${foot.hotBytes} B (~${foot.estHotTokens} tokens)，冷知识库 ${(
          foot.coldBytes / 1024
        ).toFixed(1)} KB 已转入按需检索，静态上下文节省 ${foot.savedRatioPercent}%`
      );
    }
    return;
  }

  if (cmd === 'logs') {
    const n = Number(flags.lines || 40);
    if (!fs.existsSync(LOG_PATH)) {
      console.log('(暂无同步日志)');
      return;
    }
    const lines = fs.readFileSync(LOG_PATH, 'utf8').trim().split('\n').slice(-n);
    console.log(lines.join('\n'));
    return;
  }

  if (cmd === 'notify-test') {
    const r = sendDesktopNotification(
      '🔔 AI 记忆引擎通知测试',
      '桌面弹窗工作正常！每次自动上传记忆或发生中断告警时，这里都会主动提醒你。',
      'info'
    );
    console.log(r.sent ? '✅ 桌面通知已触发' : '⚠️ 桌面通知触发失败');
    return;
  }

  if (cmd === 'config') {
    const cfg = loadConfig();
    const next = { ...cfg };
    if (flags.notify) {
      if (!['changes', 'errors', 'silent'].includes(String(flags.notify))) {
        console.error('❌ --notify 仅支持 changes | errors | silent');
        process.exit(1);
      }
      next.notifyMode = String(flags.notify);
    }
    if (flags.interval) {
      next.intervalMinutes = Math.max(1, Number(flags.interval));
      installScheduledTask(next.intervalMinutes, next.memoryRepoPath);
    }
    saveConfig(next);
    console.log('✅ 配置已更新:', JSON.stringify(next, null, 2));
    return;
  }

  if (cmd === 'panel') {
    await runInteractivePanel();
    return;
  }

  console.error(`未知命令: ${cmd}`);
  printHelp();
  process.exit(1);
}

main().catch(err => {
  console.error('❌ 执行出错:', err.message);
  process.exit(1);
});
