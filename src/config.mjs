import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ENGINE_HOME = path.join(os.homedir(), '.agent-memory-engine');
export const CONFIG_PATH = path.join(ENGINE_HOME, 'config.json');
export const STATUS_PATH = path.join(ENGINE_HOME, 'status.json');
export const LOG_PATH = path.join(ENGINE_HOME, 'sync.log');
export const BACKUP_ROOT = path.join(ENGINE_HOME, 'backups');
export const TASK_NAME = 'AIMemoryAutoSync';
export const HOT_MEMORY_BUDGET_BYTES = 2048;

export function ensureEngineHome() {
  fs.mkdirSync(ENGINE_HOME, { recursive: true });
  fs.mkdirSync(BACKUP_ROOT, { recursive: true });
}

export function getDefaultConfig() {
  return {
    memoryRepoPath: '',
    deviceId: os.hostname().toLowerCase(),
    intervalMinutes: 10,
    branch: 'main',
    notifyMode: 'changes', // 'changes' | 'errors' | 'silent'
    hotMemoryBudgetBytes: HOT_MEMORY_BUDGET_BYTES,
    clients: {
      opencode: true,
      codex: true,
      agy: true,
      workbuddy: true
    }
  };
}

export function loadConfig() {
  ensureEngineHome();
  if (!fs.existsSync(CONFIG_PATH)) {
    return getDefaultConfig();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return {
      ...getDefaultConfig(),
      ...raw,
      clients: { ...getDefaultConfig().clients, ...(raw.clients || {}) }
    };
  } catch {
    return getDefaultConfig();
  }
}

export function saveConfig(cfg) {
  ensureEngineHome();
  const merged = {
    ...getDefaultConfig(),
    ...cfg,
    clients: { ...getDefaultConfig().clients, ...(cfg.clients || {}) }
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return merged;
}

export function loadStatus() {
  ensureEngineHome();
  const fallback = {
    state: 'UNINITIALIZED', // RUNNING | PAUSED | ERROR | CONFLICT_ERROR | BLOCKED_SECRET | NETWORK_ERROR
    lastHeartbeatAt: null,
    lastSyncAt: null,
    lastPushAt: null,
    lastResult: '尚未执行同步',
    lastError: null,
    consecutiveFailures: 0,
    history: []
  };
  if (!fs.existsSync(STATUS_PATH)) return fallback;
  try {
    return { ...fallback, ...JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8')) };
  } catch {
    return fallback;
  }
}

export function updateStatus(patch, historyEntry = null, memoryRepoPath = '') {
  ensureEngineHome();
  const prev = loadStatus();
  const history = Array.isArray(prev.history) ? [...prev.history] : [];
  if (historyEntry) {
    history.unshift({
      time: new Date().toISOString(),
      ...historyEntry
    });
    if (history.length > 20) history.length = 20;
  }
  const next = {
    ...prev,
    ...patch,
    history
  };
  fs.writeFileSync(STATUS_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');

  if (memoryRepoPath && fs.existsSync(memoryRepoPath)) {
    writeLocalStateBadge(memoryRepoPath, next);
  }
  return next;
}

export function appendLog(level, message) {
  ensureEngineHome();
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
  fs.appendFileSync(LOG_PATH, line, 'utf8');
  // Rotate log if over 1 MB
  try {
    const st = fs.statSync(LOG_PATH);
    if (st.size > 1024 * 1024) {
      const content = fs.readFileSync(LOG_PATH, 'utf8');
      const lines = content.split('\n');
      fs.writeFileSync(LOG_PATH, lines.slice(-600).join('\n'), 'utf8');
    }
  } catch {
    // ignore rotation error
  }
}

export function writeLocalStateBadge(memoryRepoPath, status) {
  try {
    const badgePath = path.join(memoryRepoPath, '.local-sync-state.md');
    const icon =
      status.state === 'RUNNING'
        ? '🟢 运行中'
        : status.state === 'PAUSED'
          ? '⏸️ 已暂停'
          : '🔴 异常告警';
    const recentLines = (status.history || [])
      .slice(0, 8)
      .map(h => `- \`${h.time}\` [${h.type || 'INFO'}] ${h.summary || ''}`)
      .join('\n');

    const md = `# 本机记忆同步实时状态（自动生成，不入 Git）

- **当前状态**: ${icon} (\`${status.state}\`)
- **最近心跳**: ${status.lastHeartbeatAt || '无'}
- **最近同步**: ${status.lastSyncAt || '无'}
- **最近上传**: ${status.lastPushAt || '无'}
- **最近结果**: ${status.lastResult || '无'}
${status.lastError ? `- **错误信息**: ⚠️ ${status.lastError}\n` : ''}
## 最近同步记录
${recentLines || '- 暂无记录'}

---
> 常用命令：\`mem-sync status\` 查看详情 | \`mem-sync now\` 立即同步 | \`mem-sync pause\` 暂停 | \`mem-sync resume\` 恢复
`;
    fs.writeFileSync(badgePath, md, 'utf8');
  } catch {
    // non-fatal
  }
}
