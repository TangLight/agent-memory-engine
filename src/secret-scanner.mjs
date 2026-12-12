import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_FILENAMES = new Set([
  'auth.json',
  'auth.lock',
  'models.json',
  'keyblob',
  '.env',
  '.env.local',
  '.env.production',
  'credentials.json',
  'id_rsa',
  'id_ed25519'
]);

const FORBIDDEN_EXTENSIONS = new Set([
  '.sqlite',
  '.sqlite3',
  '.db',
  '.db-wal',
  '.db-shm',
  '.pem',
  '.key',
  '.pfx',
  '.p12'
]);

const SECRET_PATTERNS = [
  { name: 'OpenAI / DeepSeek / LiteLLM Key (sk-...)', regex: /\bsk-[A-Za-z0-9_-]{18,}\b/ },
  { name: 'GitHub Token (ghp_/gho_/ghs_/github_pat_)', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{25,})\b/ },
  { name: 'Google API Key (AIza...)', regex: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: 'Tencent / Cloud AccessKey (AKID...)', regex: /\bAKID[A-Za-z0-9]{16,}\b/ },
  { name: 'AWS Access Key (AKIA...)', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack Token (xox...)', regex: /\bxox[baprs]-[A-Za-z0-9-]{18,}\b/ },
  { name: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  {
    name: 'Hardcoded API Key / Token Assignment',
    regex: /(?:api[_-]?key|access[_-]?token|secret[_-]?key|master[_-]?key)\s*[:=]\s*["'](?!(?:<REDACTED>|YOUR_|sk-xxx|\$\{))[A-Za-z0-9._-]{20,}["']/i
  }
];

const TEXT_FILE_REGEX = /\.(md|txt|json|jsonc|yaml|yml|toml|ini|cfg|conf|js|mjs|cjs|ts|tsx|py|pyw|sh|bash|bat|cmd|ps1|vbs|xml|html|css)$/i;

function isIgnoredDir(name) {
  return name === '.git' || name === 'node_modules';
}

export function scanFileForSecrets(filePath, rootDir = '') {
  const findings = [];
  const relPath = rootDir ? path.relative(rootDir, filePath) : filePath;
  const baseName = path.basename(filePath);
  const lowerBase = baseName.toLowerCase();
  const ext = path.extname(lowerBase);

  if (FORBIDDEN_FILENAMES.has(lowerBase)) {
    findings.push({
      file: relPath,
      line: 0,
      rule: `禁止同步高危敏感文件 (${baseName})`
    });
    return findings;
  }

  if (FORBIDDEN_EXTENSIONS.has(ext) || lowerBase.endsWith('.sqlite-wal') || lowerBase.endsWith('.sqlite-shm')) {
    findings.push({
      file: relPath,
      line: 0,
      rule: `禁止同步本地数据库或密钥证书文件 (*${ext})`
    });
    return findings;
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return findings;
  }

  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) {
    return findings;
  }

  if (!TEXT_FILE_REGEX.test(lowerBase) && ext !== '') {
    return findings;
  }

  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return findings;
  }

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('<REDACTED>') || line.includes('mem-sync:allow-secret')) continue;
    for (const rule of SECRET_PATTERNS) {
      if (rule.regex.test(line)) {
        findings.push({
          file: relPath,
          line: i + 1,
          rule: rule.name
        });
      }
    }
  }

  return findings;
}

export function scanDirectoryForSecrets(rootDir) {
  const findings = [];
  if (!fs.existsSync(rootDir)) return findings;

  function walk(current) {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (isIgnoredDir(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        if (entry.name === '.local-sync-state.md') continue;
        findings.push(...scanFileForSecrets(full, rootDir));
      }
    }
  }

  walk(rootDir);
  return findings;
}

export function redactSecretsFromText(text) {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{18,}\b/g, '<REDACTED_SK_KEY>')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{25,})\b/g, '<REDACTED_GH_TOKEN>')
    .replace(/\bAIza[0-9A-Za-z_-]{30,}\b/g, '<REDACTED_GOOGLE_KEY>')
    .replace(/\bAKID[A-Za-z0-9]{16,}\b/g, '<REDACTED_AKID>')
    .replace(
      /((?:api[_-]?key|access[_-]?token|secret[_-]?key|master[_-]?key)\s*[:=]\s*["']?)([^"'\s,\r\n#}]+)(["']?)/gi,
      '$1<REDACTED>$3'
    );
}
