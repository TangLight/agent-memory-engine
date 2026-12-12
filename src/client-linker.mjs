import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BACKUP_ROOT, appendLog } from './config.mjs';
import { scanDirectoryForSecrets, scanFileForSecrets } from './secret-scanner.mjs';

const MARKER_START = '<!-- AIMEMORY-SHARED-START -->';
const MARKER_END = '<!-- AIMEMORY-SHARED-END -->';

const IGNORED_SKILL_DIRS = new Set([
  '.system',
  'ctx-doctor',
  'ctx-stats',
  'ctx-upgrade',
  'cache',
  'node_modules'
]);

function toPosixPath(p) {
  return p.replace(/\\/g, '/');
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function backupPathOnce(srcPath, label) {
  if (!fs.existsSync(srcPath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(BACKUP_ROOT, `${stamp}_${label}_${path.basename(srcPath)}`);
  const st = fs.lstatSync(srcPath);
  if (st.isSymbolicLink()) return null;
  if (st.isDirectory()) {
    copyDirRecursive(srcPath, dest);
  } else if (st.isFile()) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(srcPath, dest);
  }
  return dest;
}

function isJunctionOrSymlinkPointingTo(linkPath, expectedTarget) {
  try {
    const st = fs.lstatSync(linkPath);
    if (!st.isSymbolicLink()) return false;
    const realLink = fs.realpathSync(linkPath);
    const realTarget = fs.realpathSync(expectedTarget);
    return path.resolve(realLink).toLowerCase() === path.resolve(realTarget).toLowerCase();
  } catch {
    return false;
  }
}

function syncManagedMarkdownBlock(targetFile, sharedMemoryMdPath, memoryRepoPath, options = {}) {
  const sharedContent = fs.existsSync(sharedMemoryMdPath)
    ? fs.readFileSync(sharedMemoryMdPath, 'utf8').trim()
    : '# Shared AI Memory\n';

  const posixRepo = toPosixPath(memoryRepoPath);
  const block = [
    MARKER_START,
    `<!-- 自动同步区块：唯一真源位于 ${posixRepo}/shared/MEMORY.md，请勿手动改写本区块标记 -->`,
    sharedContent,
    '',
    `> **记忆读写约定**：新增跨端长期经验请写入 \`${posixRepo}/shared/memory/\` 或 \`${posixRepo}/shared/knowledge/\`；保持热索引 \`shared/MEMORY.md\` ≤ 2KB，长文档优先使用 \`context-mode\` (\`ctx_search\`) 按需检索。`,
    MARKER_END
  ].join('\n');

  fs.mkdirSync(path.dirname(targetFile), { recursive: true });

  if (!fs.existsSync(targetFile)) {
    const header = options.defaultHeader ? `${options.defaultHeader}\n\n` : '';
    fs.writeFileSync(targetFile, `${header}${block}\n`, 'utf8');
    return { updated: true, created: true };
  }

  const existing = fs.readFileSync(targetFile, 'utf8');

  // Optional: harvest new notes from WorkBuddy MEMORY.md outside the managed block
  if (options.harvestToInboxPath) {
    const stripped = existing.includes(MARKER_START)
      ? existing.replace(new RegExp(`${MARKER_START}[\\s\\S]*?${MARKER_END}`, 'g'), '').trim()
      : existing.trim();
    if (stripped.length > 0) {
      const secretHits = scanFileForSecrets(targetFile);
      if (secretHits.length === 0) {
        const prevInbox = fs.existsSync(options.harvestToInboxPath)
          ? fs.readFileSync(options.harvestToInboxPath, 'utf8')
          : '';
        if (!prevInbox.includes(stripped)) {
          fs.mkdirSync(path.dirname(options.harvestToInboxPath), { recursive: true });
          const nextInbox =
            (prevInbox ? prevInbox.trimEnd() + '\n\n' : '# WorkBuddy 本机增量笔记归档\n\n') +
            `## 归档于 ${new Date().toISOString().slice(0, 10)}\n\n${stripped}\n`;
          fs.writeFileSync(options.harvestToInboxPath, nextInbox, 'utf8');
        }
      }
    }
  }

  let nextContent;
  if (existing.includes(MARKER_START) && existing.includes(MARKER_END)) {
    const regex = new RegExp(`${MARKER_START}[\\s\\S]*?${MARKER_END}`);
    nextContent = existing.replace(regex, block);
  } else {
    backupPathOnce(targetFile, options.clientName || 'client');
    nextContent = existing.trimEnd() + '\n\n' + block + '\n';
  }

  if (nextContent !== existing) {
    fs.writeFileSync(targetFile, nextContent, 'utf8');
    return { updated: true, created: false };
  }
  return { updated: false, created: false };
}

function harvestSkillsFromClient(clientSkillsDir, sharedSkillsDir, clientName, report) {
  fs.mkdirSync(sharedSkillsDir, { recursive: true });
  fs.mkdirSync(clientSkillsDir, { recursive: true });

  for (const entry of fs.readdirSync(clientSkillsDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_') || IGNORED_SKILL_DIRS.has(entry.name)) {
      continue;
    }
    const localSkillPath = path.join(clientSkillsDir, entry.name);
    const sharedSkillPath = path.join(sharedSkillsDir, entry.name);
    const st = fs.lstatSync(localSkillPath);

    if (st.isSymbolicLink()) {
      try {
        const realTarget = fs.realpathSync(localSkillPath);
        if (!fs.existsSync(sharedSkillPath) && fs.existsSync(path.join(realTarget, 'SKILL.md'))) {
          const secrets = scanDirectoryForSecrets(realTarget);
          if (secrets.length === 0) {
            copyDirRecursive(realTarget, sharedSkillPath);
            report.harvested.push(entry.name);
          } else {
            report.skippedSecrets.push(entry.name);
          }
        }
      } catch {
        // broken symlink, will heal in Pass 2 if exists in shared
      }
      continue;
    }

    if (st.isDirectory() && fs.existsSync(path.join(localSkillPath, 'SKILL.md'))) {
      const secrets = scanDirectoryForSecrets(localSkillPath);
      if (secrets.length > 0) {
        report.skippedSecrets.push(entry.name);
        continue;
      }
      if (!fs.existsSync(sharedSkillPath)) {
        copyDirRecursive(localSkillPath, sharedSkillPath);
        report.harvested.push(entry.name);
      }
      backupPathOnce(localSkillPath, `${clientName}-skill`);
      fs.rmSync(localSkillPath, { recursive: true, force: true });
      fs.symlinkSync(sharedSkillPath, localSkillPath, 'junction');
      report.linked.push(entry.name);
    }
  }
}

function linkSharedSkillsToClient(clientSkillsDir, sharedSkillsDir, clientName, report) {
  for (const entry of fs.readdirSync(sharedSkillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const sharedSkillPath = path.join(sharedSkillsDir, entry.name);
    if (!fs.existsSync(path.join(sharedSkillPath, 'SKILL.md'))) continue;

    const localSkillPath = path.join(clientSkillsDir, entry.name);
    if (isJunctionOrSymlinkPointingTo(localSkillPath, sharedSkillPath)) {
      if (!report.linked.includes(entry.name)) {
        report.healthy.push(entry.name);
      }
      continue;
    }

    if (fs.existsSync(localSkillPath) || fs.lstatSync(localSkillPath, { throwIfNoEntry: false })) {
      const st = fs.lstatSync(localSkillPath);
      if (st.isSymbolicLink()) {
        fs.unlinkSync(localSkillPath);
      } else {
        backupPathOnce(localSkillPath, `${clientName}-skill-conflict`);
        fs.rmSync(localSkillPath, { recursive: true, force: true });
      }
    }

    fs.symlinkSync(sharedSkillPath, localSkillPath, 'junction');
    if (!report.linked.includes(entry.name)) {
      report.linked.push(entry.name);
    }
  }
}

function syncOpenCodeClient(homeDir, sharedMemoryMdPath, sharedSkillsDir) {
  const opencodeDir = path.join(homeDir, '.config', 'opencode');
  if (!fs.existsSync(opencodeDir)) {
    return { detected: false, client: 'opencode' };
  }

  const jsonPath = path.join(opencodeDir, 'opencode.json');
  const targetConfigPath = fs.existsSync(jsonPath)
    ? jsonPath
    : path.join(opencodeDir, 'opencode.jsonc');

  let cfg = { $schema: 'https://opencode.ai/config.json' };
  if (fs.existsSync(targetConfigPath)) {
    try {
      const raw = fs.readFileSync(targetConfigPath, 'utf8');
      const stripped = raw.replace(/^\s*\/\/.*$/gm, '');
      cfg = JSON.parse(stripped);
    } catch (err) {
      appendLog('WARN', `OpenCode 配置解析跳过 (${targetConfigPath}): ${err.message}`);
      return { detected: true, client: 'opencode', error: err.message };
    }
  }

  const memPosix = toPosixPath(sharedMemoryMdPath);
  const skillsPosix = toPosixPath(sharedSkillsDir);

  const instructions = Array.isArray(cfg.instructions) ? [...cfg.instructions] : [];
  const skills = Array.isArray(cfg.skills) ? [...cfg.skills] : [];

  let changed = false;
  if (!instructions.some(x => toPosixPath(String(x)).toLowerCase() === memPosix.toLowerCase())) {
    instructions.push(memPosix);
    changed = true;
  }
  if (!skills.some(x => toPosixPath(String(x)).toLowerCase() === skillsPosix.toLowerCase())) {
    skills.push(skillsPosix);
    changed = true;
  }

  if (changed) {
    backupPathOnce(targetConfigPath, 'opencode-config');
    cfg.instructions = instructions;
    cfg.skills = skills;
    fs.writeFileSync(targetConfigPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  }

  return {
    detected: true,
    client: 'opencode',
    configPath: targetConfigPath,
    updated: changed,
    healthy: true
  };
}

export function linkAllClients(config, options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const memoryRepoPath = config.memoryRepoPath;
  if (!memoryRepoPath || !fs.existsSync(memoryRepoPath)) {
    throw new Error(`记忆仓库路径不存在: ${memoryRepoPath}`);
  }

  const sharedMemoryMdPath = path.join(memoryRepoPath, 'shared', 'MEMORY.md');
  const sharedSkillsDir = path.join(memoryRepoPath, 'shared', 'skills');
  fs.mkdirSync(sharedSkillsDir, { recursive: true });

  const results = {};

  // 1. OpenCode
  if (config.clients?.opencode !== false) {
    results.opencode = syncOpenCodeClient(homeDir, sharedMemoryMdPath, sharedSkillsDir);
  }

  const junctionClients = [
    {
      id: 'codex',
      enabled: config.clients?.codex !== false,
      rootDir: path.join(homeDir, '.codex'),
      skillsDir: path.join(homeDir, '.codex', 'skills'),
      mdFile: path.join(homeDir, '.codex', 'AGENTS.md'),
      mdOptions: { clientName: 'codex', defaultHeader: '# Codex 全局指令与共享记忆' }
    },
    {
      id: 'agy',
      enabled: config.clients?.agy !== false,
      rootDir: path.join(homeDir, '.gemini'),
      skillsDir: path.join(homeDir, '.gemini', 'config', 'skills'),
      mdFile: path.join(homeDir, '.gemini', 'GEMINI.md'),
      mdOptions: { clientName: 'agy', defaultHeader: '# Gemini / Antigravity 全局规则' }
    },
    {
      id: 'workbuddy',
      enabled: config.clients?.workbuddy !== false,
      rootDir: path.join(homeDir, '.workbuddy'),
      skillsDir: path.join(homeDir, '.workbuddy', 'skills'),
      mdFile: path.join(homeDir, '.workbuddy', 'MEMORY.md'),
      mdOptions: {
        clientName: 'workbuddy',
        harvestToInboxPath: path.join(memoryRepoPath, 'shared', 'memory', 'workbuddy-notes.md')
      }
    }
  ];

  const activeReports = new Map();

  // Pass 1: Harvest any newly added skills from every detected client into shared/skills
  for (const c of junctionClients) {
    if (!c.enabled || !fs.existsSync(c.rootDir)) {
      results[c.id] = { detected: false, client: c.id };
      continue;
    }
    const rep = {
      detected: true,
      client: c.id,
      skillsDir: c.skillsDir,
      harvested: [],
      linked: [],
      healthy: [],
      skippedSecrets: []
    };
    harvestSkillsFromClient(c.skillsDir, sharedSkillsDir, c.id, rep);
    activeReports.set(c.id, { spec: c, rep });
  }

  // Pass 2: Link all shared skills out to every detected client & update global memory entrypoints
  for (const [id, { spec, rep }] of activeReports.entries()) {
    linkSharedSkillsToClient(spec.skillsDir, sharedSkillsDir, id, rep);
    const mdRep = syncManagedMarkdownBlock(spec.mdFile, sharedMemoryMdPath, memoryRepoPath, spec.mdOptions);
    results[id] = { ...rep, instructionsUpdated: mdRep.updated };
  }

  return results;
}
