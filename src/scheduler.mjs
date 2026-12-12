import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TASK_NAME, appendLog, updateStatus } from './config.mjs';
import { sendDesktopNotification } from './notifier.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_ROOT = path.resolve(__dirname, '..');

function runPowerShell(psScript) {
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { encoding: 'utf8', timeout: 20000, windowsHide: true }
  );
  return {
    ok: res.status === 0,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim()
  };
}

export function getScheduledTaskStatus() {
  if (os.platform() !== 'win32') {
    return { installed: false, platform: os.platform() };
  }

  const ps = `
$ErrorActionPreference = 'Stop'
try {
  $t = Get-ScheduledTask -TaskName '${TASK_NAME}'
  $info = Get-ScheduledTaskInfo -TaskName '${TASK_NAME}'
  [PSCustomObject]@{
    installed = $true
    state = [string]$t.State
    lastRunTime = if ($info.LastRunTime) { $info.LastRunTime.ToString('o') } else { $null }
    nextRunTime = if ($info.NextRunTime) { $info.NextRunTime.ToString('o') } else { $null }
    lastTaskResult = $info.LastTaskResult
  } | ConvertTo-Json -Compress
} catch {
  [PSCustomObject]@{ installed = $false } | ConvertTo-Json -Compress
}
`;
  const res = runPowerShell(ps);
  if (!res.ok || !res.stdout) return { installed: false };
  try {
    return JSON.parse(res.stdout);
  } catch {
    return { installed: false };
  }
}

export function installScheduledTask(intervalMinutes = 10, memoryRepoPath = '') {
  if (os.platform() !== 'win32') {
    throw new Error('Windows 计划任务仅支持 Windows 平台');
  }

  const mins = Math.max(1, Math.min(1440, Number(intervalMinutes) || 10));
  const nodeExe = process.execPath;
  const cliScript = path.join(ENGINE_ROOT, 'bin', 'mem-sync.mjs');
  const vbsWrapper = path.join(ENGINE_ROOT, 'scripts', 'run-hidden.vbs');

  const argStr = `//B //Nologo "${vbsWrapper}" "${nodeExe}" "${cliScript}"`;

  const ps = `
$ErrorActionPreference = 'Stop'
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '${argStr.replace(/'/g, "''")}'
$triggerRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes ${mins}) -RepetitionDuration (New-TimeSpan -Days 3650)
$triggerLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName '${TASK_NAME}' -Action $action -Trigger @($triggerRepeat, $triggerLogon) -Settings $settings -Description 'AI Agent 多端长期记忆定时同步与巡检任务 (agent-memory-engine)' -Force | Out-Null
Write-Output 'INSTALLED'
`;
  const res = runPowerShell(ps);
  if (!res.ok) {
    throw new Error(`注册定时任务失败: ${res.stderr || res.stdout}`);
  }

  appendLog('INFO', `已开启定时任务 ${TASK_NAME}（每 ${mins} 分钟静默同步一次）`);
  updateStatus(
    { state: 'RUNNING', lastError: null },
    { type: 'TASK_ON', summary: `已开启定时任务（每 ${mins} 分钟）` },
    memoryRepoPath
  );
  return getScheduledTaskStatus();
}

export function pauseScheduledTask(memoryRepoPath = '', notify = true) {
  const ps = `Disable-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction Stop | Out-Null; Write-Output 'PAUSED'`;
  const res = runPowerShell(ps);
  if (!res.ok) {
    throw new Error(`暂停定时任务失败: ${res.stderr}`);
  }
  appendLog('INFO', `已暂停定时同步任务 ${TASK_NAME}`);
  updateStatus(
    { state: 'PAUSED' },
    { type: 'TASK_PAUSE', summary: '用户手动暂停定时同步' },
    memoryRepoPath
  );
  if (notify) {
    sendDesktopNotification('⏸️ AI 记忆定时同步已暂停', '可随时运行 mem-sync resume 或打开控制台恢复。', 'info');
  }
  return getScheduledTaskStatus();
}

export function resumeScheduledTask(memoryRepoPath = '', notify = true) {
  const ps = `Enable-ScheduledTask -TaskName '${TASK_NAME}' -ErrorAction Stop | Out-Null; Write-Output 'RESUMED'`;
  const res = runPowerShell(ps);
  if (!res.ok) {
    throw new Error(`恢复定时任务失败: ${res.stderr}`);
  }
  appendLog('INFO', `已恢复定时同步任务 ${TASK_NAME}`);
  updateStatus(
    { state: 'RUNNING', lastError: null },
    { type: 'TASK_RESUME', summary: '用户恢复定时同步' },
    memoryRepoPath
  );
  if (notify) {
    sendDesktopNotification('▶️ AI 记忆定时同步已开启', '后台定时巡检与 GitHub 记忆同步已恢复运行。', 'info');
  }
  return getScheduledTaskStatus();
}

export function uninstallScheduledTask(memoryRepoPath = '') {
  const ps = `Unregister-ScheduledTask -TaskName '${TASK_NAME}' -Confirm:$false -ErrorAction SilentlyContinue; Write-Output 'REMOVED'`;
  runPowerShell(ps);
  appendLog('INFO', `已卸载定时同步任务 ${TASK_NAME}`);
  updateStatus(
    { state: 'PAUSED' },
    { type: 'TASK_REMOVE', summary: '已卸载定时同步任务' },
    memoryRepoPath
  );
}
