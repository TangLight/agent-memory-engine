import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOT_MEMORY_BUDGET_BYTES, appendLog, updateStatus } from './config.mjs';
import { linkAllClients } from './client-linker.mjs';
import { sendDesktopNotification } from './notifier.mjs';
import { scanDirectoryForSecrets } from './secret-scanner.mjs';

function runGit(repoPath, args, timeout = 45000) {
  const res = spawnSync('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    timeout,
    windowsHide: true
  });
  return {
    ok: res.status === 0,
    code: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim()
  };
}

export function getGitRepoStatus(repoPath, branch = 'main') {
  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) {
    return { initialized: false };
  }
  const porcelain = runGit(repoPath, ['status', '--porcelain']);
  const changedFiles = porcelain.stdout
    ? porcelain.stdout.split(/\r?\n/).filter(Boolean)
    : [];
  const lastCommit = runGit(repoPath, ['log', '-1', '--format=%h %s (%ci)']);
  const remoteUrl = runGit(repoPath, ['remote', 'get-url', 'origin']);
  const aheadBehind = runGit(repoPath, ['rev-list', '--left-right', '--count', `origin/${branch}...HEAD`]);

  let behind = 0;
  let ahead = 0;
  if (aheadBehind.ok && aheadBehind.stdout) {
    const parts = aheadBehind.stdout.split(/\s+/);
    behind = Number(parts[0] || 0);
    ahead = Number(parts[1] || 0);
  }

  return {
    initialized: true,
    dirtyCount: changedFiles.length,
    changedFiles,
    lastCommit: lastCommit.ok ? lastCommit.stdout : '尚无提交',
    remoteUrl: remoteUrl.ok ? remoteUrl.stdout : '',
    ahead,
    behind
  };
}

export function runSyncCycle(config, options = {}) {
  const repoPath = config.memoryRepoPath;
  const branch = config.branch || 'main';
  const deviceId = config.deviceId || 'local-device';
  const nowIso = new Date().toISOString();

  if (!repoPath || !fs.existsSync(path.join(repoPath, '.git'))) {
    const msg = `记忆仓库未初始化或不存在: ${repoPath || '(未配置)'}`;
    appendLog('ERROR', msg);
    updateStatus(
      {
        state: 'ERROR',
        lastHeartbeatAt: nowIso,
        lastError: msg
      },
      { type: 'ERROR', summary: msg },
      repoPath
    );
    return { ok: false, stage: 'check-repo', error: msg };
  }

  // Step 1: Link & heal multi-client junctions + harvest new skills/notes
  let linkReport = null;
  if (options.skipLink !== true) {
    try {
      linkReport = linkAllClients(config, options);
    } catch (err) {
      appendLog('WARN', `多端挂载巡检警告: ${err.message}`);
    }
  }

  // Step 2: Hot memory budget check
  const hotMemPath = path.join(repoPath, 'shared', 'MEMORY.md');
  let hotMemWarning = null;
  if (fs.existsSync(hotMemPath)) {
    const hotBytes = fs.statSync(hotMemPath).size;
    const budget = config.hotMemoryBudgetBytes || HOT_MEMORY_BUDGET_BYTES;
    if (hotBytes > budget) {
      hotMemWarning = `热记忆 shared/MEMORY.md 当前 ${hotBytes} B，超出 ${budget} B 省流预算，建议将细节移入 shared/knowledge/`;
      appendLog('WARN', hotMemWarning);
    }
  }

  // Step 3: Security gate — scan entire repository for accidental plaintext secrets BEFORE staging
  const secrets = scanDirectoryForSecrets(repoPath);
  if (secrets.length > 0) {
    const first = secrets[0];
    const errMsg = `拦截到敏感密钥，已阻断上传: ${first.file}${first.line ? ':' + first.line : ''} (${first.rule})`;
    appendLog('ERROR', errMsg);
    updateStatus(
      {
        state: 'BLOCKED_SECRET',
        lastHeartbeatAt: nowIso,
        lastSyncAt: nowIso,
        lastResult: errMsg,
        lastError: errMsg
      },
      { type: 'BLOCKED_SECRET', summary: errMsg },
      repoPath
    );
    if (config.notifyMode !== 'silent') {
      sendDesktopNotification('🛑 AI 记忆上传已拦截（发现密钥）', errMsg, 'error');
    }
    return { ok: false, stage: 'secret-scan', error: errMsg, secrets };
  }

  // Step 4: Stage & commit local changes if any
  const statusBefore = runGit(repoPath, ['status', '--porcelain']);
  const localLines = statusBefore.stdout
    ? statusBefore.stdout.split(/\r?\n/).filter(Boolean)
    : [];

  let committedCount = 0;
  if (localLines.length > 0) {
    const addRes = runGit(repoPath, ['add', '-A']);
    if (!addRes.ok) {
      const errMsg = `git add 失败: ${addRes.stderr}`;
      appendLog('ERROR', errMsg);
      return { ok: false, stage: 'git-add', error: errMsg };
    }

    const staged = runGit(repoPath, ['diff', '--cached', '--name-only']);
    const stagedFiles = staged.stdout ? staged.stdout.split(/\r?\n/).filter(Boolean) : [];
    committedCount = stagedFiles.length;

    if (committedCount > 0) {
      const ts = new Date().toLocaleString('zh-CN', { hour12: false });
      const preview = stagedFiles.slice(0, 3).join(', ') + (stagedFiles.length > 3 ? '...' : '');
      const commitMsg = `sync(${deviceId}): update ${committedCount} file(s) [${preview}] @ ${ts}`;
      const commitRes = runGit(repoPath, ['commit', '-m', commitMsg]);
      if (!commitRes.ok) {
        const errMsg = `git commit 失败: ${commitRes.stderr}`;
        appendLog('ERROR', errMsg);
        return { ok: false, stage: 'git-commit', error: errMsg };
      }
      appendLog('INFO', `本地提交完成 (${committedCount} 个文件): ${preview}`);
    }
  }

  // Step 5: Sync with GitHub remote if configured
  const remoteCheck = runGit(repoPath, ['remote', 'get-url', 'origin']);
  if (!remoteCheck.ok || !remoteCheck.stdout) {
    const summary = committedCount > 0
      ? `本地已提交 ${committedCount} 个文件（尚未配置远端 origin）`
      : '本地无变更（尚未配置远端 origin）';
    updateStatus(
      {
        state: 'RUNNING',
        lastHeartbeatAt: nowIso,
        lastSyncAt: nowIso,
        lastResult: summary,
        lastError: null,
        consecutiveFailures: 0
      },
      committedCount > 0 ? { type: 'LOCAL_COMMIT', summary } : null,
      repoPath
    );
    return { ok: true, committedCount, pushed: false, pulledCount: 0, summary, linkReport, hotMemWarning };
  }

  // Fetch remote
  const fetchRes = runGit(repoPath, ['fetch', 'origin', branch], 60000);
  if (!fetchRes.ok) {
    // Handle empty remote branch on initial repo
    if (!fetchRes.stderr.includes("couldn't find remote ref")) {
      const errMsg = `连接 GitHub 失败: ${fetchRes.stderr.split('\n')[0]}`;
      appendLog('ERROR', errMsg);
      updateStatus(
        {
          state: 'NETWORK_ERROR',
          lastHeartbeatAt: nowIso,
          lastSyncAt: nowIso,
          lastResult: errMsg,
          lastError: errMsg
        },
        { type: 'NETWORK_ERROR', summary: errMsg },
        repoPath
      );
      if (config.notifyMode !== 'silent') {
        sendDesktopNotification('⚠️ AI 记忆同步中断（网络异常）', errMsg, 'error');
      }
      return { ok: false, stage: 'git-fetch', error: errMsg };
    }
  }

  // Check ahead/behind against origin/<branch>
  let pulledCount = 0;
  const revCheck = runGit(repoPath, ['rev-list', '--left-right', '--count', `origin/${branch}...HEAD`]);
  let behind = 0;
  let ahead = committedCount > 0 ? 1 : 0;

  if (revCheck.ok && revCheck.stdout) {
    const [b, a] = revCheck.stdout.split(/\s+/).map(Number);
    behind = b || 0;
    ahead = a || 0;
  }

  if (behind > 0) {
    const rebaseRes = runGit(repoPath, ['rebase', `origin/${branch}`], 60000);
    if (!rebaseRes.ok) {
      // Auto-abort rebase so local workspace stays clean and usable!
      runGit(repoPath, ['rebase', '--abort']);
      const errMsg = `多端修改发生 Git 冲突，已自动回退保护本地文件，请运行 mem-sync status 检查`;
      appendLog('ERROR', `${errMsg} | ${rebaseRes.stderr}`);
      updateStatus(
        {
          state: 'CONFLICT_ERROR',
          lastHeartbeatAt: nowIso,
          lastSyncAt: nowIso,
          lastResult: errMsg,
          lastError: errMsg
        },
        { type: 'CONFLICT_ERROR', summary: errMsg },
        repoPath
      );
      if (config.notifyMode !== 'silent') {
        sendDesktopNotification('⚠️ AI 记忆同步冲突需处理', errMsg, 'error');
      }
      return { ok: false, stage: 'git-rebase', error: errMsg };
    }
    pulledCount = behind;
    appendLog('INFO', `已从云端拉取合并 ${pulledCount} 个新提交`);
  }

  let pushed = false;
  if (ahead > 0 || !revCheck.ok) {
    const pushRes = runGit(repoPath, ['push', '-u', 'origin', branch], 60000);
    if (!pushRes.ok) {
      const errMsg = `推送到 GitHub 失败: ${pushRes.stderr.split('\n')[0]}`;
      appendLog('ERROR', errMsg);
      updateStatus(
        {
          state: 'NETWORK_ERROR',
          lastHeartbeatAt: nowIso,
          lastSyncAt: nowIso,
          lastResult: errMsg,
          lastError: errMsg
        },
        { type: 'NETWORK_ERROR', summary: errMsg },
        repoPath
      );
      if (config.notifyMode !== 'silent') {
        sendDesktopNotification('⚠️ AI 记忆上传 GitHub 失败', errMsg, 'error');
      }
      return { ok: false, stage: 'git-push', error: errMsg };
    }
    pushed = true;
    appendLog('INFO', `成功推送记忆更新至 GitHub (${branch})`);
  }

  const changedAnything = pushed || pulledCount > 0 || committedCount > 0;
  const summary = changedAnything
    ? `同步成功（上传变更文件: ${committedCount}，拉取远端提交: ${pulledCount}）`
    : '心跳正常（云端与本机四端记忆已是最新）';

  updateStatus(
    {
      state: 'RUNNING',
      lastHeartbeatAt: nowIso,
      lastSyncAt: nowIso,
      ...(pushed ? { lastPushAt: nowIso } : {}),
      lastResult: summary,
      lastError: null,
      consecutiveFailures: 0
    },
    changedAnything ? { type: 'SYNC_OK', summary } : null,
    repoPath
  );

  if (changedAnything && config.notifyMode === 'changes' && !options.silentToast) {
    sendDesktopNotification('🧠 AI 记忆已同步至 GitHub', summary, 'info');
  }

  return {
    ok: true,
    committedCount,
    pulledCount,
    pushed,
    summary,
    linkReport,
    hotMemWarning
  };
}
