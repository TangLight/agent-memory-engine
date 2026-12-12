import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOT_MEMORY_BUDGET_BYTES } from './config.mjs';

function runCliCommand(commandLine, timeout = 25000) {
  if (process.platform === 'win32') {
    return spawnSync('cmd.exe', ['/d', '/s', '/c', commandLine], {
      encoding: 'utf8',
      timeout,
      windowsHide: true
    });
  }
  return spawnSync('/bin/sh', ['-c', commandLine], {
    encoding: 'utf8',
    timeout
  });
}

export function checkContextModeHealth() {
  const res = runCliCommand('context-mode doctor', 25000);

  const output = ((res.stdout || '') + '\n' + (res.stderr || '')).trim();
  const installed = res.status === 0 || output.includes('AGENT');
  const agents = [];

  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^(codex|opencode|vscode|claude-code|gemini|copilot-cli)\s+(PASS|FAIL|SKIPPED)\s+(.*)$/);
    if (m) {
      agents.push({ agent: m[1], status: m[2], detail: m[3].trim() });
    }
  }

  // Deduplicate repeated lines printed by context-mode doctor
  const seen = new Map();
  for (const a of agents) seen.set(a.agent, a);

  return {
    installed,
    ok: res.status === 0,
    agents: Array.from(seen.values()),
    raw: output
  };
}

export function ensureContextModeSetup() {
  const res = runCliCommand('context-mode setup --yes', 60000);
  return {
    ok: res.status === 0,
    output: ((res.stdout || '') + '\n' + (res.stderr || '')).trim()
  };
}

export function analyzeMemoryFootprint(memoryRepoPath, budgetBytes = HOT_MEMORY_BUDGET_BYTES) {
  if (!memoryRepoPath || !fs.existsSync(memoryRepoPath)) {
    return null;
  }

  const hotPath = path.join(memoryRepoPath, 'shared', 'MEMORY.md');
  const hotBytes = fs.existsSync(hotPath) ? fs.statSync(hotPath).size : 0;
  const estHotTokens = Math.ceil(hotBytes / 3.5);

  let coldFiles = 0;
  let coldBytes = 0;
  for (const sub of ['memory', 'knowledge', 'rules']) {
    const dir = path.join(memoryRepoPath, 'shared', sub);
    if (!fs.existsSync(dir)) continue;
    const stack = [dir];
    while (stack.length > 0) {
      const cur = stack.pop();
      for (const d of fs.readdirSync(cur, { withFileTypes: true })) {
        const full = path.join(cur, d.name);
        if (d.isDirectory()) stack.push(full);
        else if (d.isFile()) {
          coldFiles++;
          coldBytes += fs.statSync(full).size;
        }
      }
    }
  }

  const skillsDir = path.join(memoryRepoPath, 'shared', 'skills');
  const skillNames = fs.existsSync(skillsDir)
    ? fs.readdirSync(skillsDir, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name)
    : [];

  const totalBytes = hotBytes + coldBytes;
  const savedRatio = totalBytes > 0 ? (((totalBytes - hotBytes) / totalBytes) * 100).toFixed(1) : '0.0';

  return {
    hotBytes,
    budgetBytes,
    withinBudget: hotBytes <= budgetBytes,
    estHotTokens,
    coldFiles,
    coldBytes,
    skillCount: skillNames.length,
    skillNames,
    savedRatioPercent: savedRatio
  };
}
