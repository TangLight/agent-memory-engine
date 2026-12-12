import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { linkAllClients } from '../src/client-linker.mjs';
import { runSyncCycle } from '../src/git-sync.mjs';
import { analyzeMemoryFootprint } from '../src/optimizer.mjs';
import { scanDirectoryForSecrets } from '../src/secret-scanner.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('secret-scanner blocks API keys and forbidden files while allowing clean markdown', () => {
  const dir = makeTempDir('mem-secret-test-');
  try {
    fs.writeFileSync(path.join(dir, 'clean.md'), '# Clean Note\n- Use env var TENCENT_TOKENHUB_API_KEY\n', 'utf8');
    assert.equal(scanDirectoryForSecrets(dir).length, 0);

    const fakeSk = 'sk-' + '1234567890abcdefghijklmnop';
    fs.writeFileSync(path.join(dir, 'leaked.yaml'), `api_key: "${fakeSk}"\n`, 'utf8');
    const hits = scanDirectoryForSecrets(dir);
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].file, 'leaked.yaml');

    fs.unlinkSync(path.join(dir, 'leaked.yaml'));
    fs.writeFileSync(path.join(dir, 'auth.json'), '{}', 'utf8');
    const fileHits = scanDirectoryForSecrets(dir);
    assert.equal(fileHits.length, 1);
    assert.match(fileHits[0].rule, /auth\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('client-linker harvests local skills and creates shared Junctions across clients', () => {
  const fakeHome = makeTempDir('mem-home-test-');
  const repoDir = makeTempDir('mem-repo-test-');

  try {
    // Prepare memory repo
    fs.mkdirSync(path.join(repoDir, 'shared', 'skills', 'shared-skill-a'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'shared', 'MEMORY.md'), '# Shared Hot Index\n- Rule 1\n', 'utf8');
    fs.writeFileSync(
      path.join(repoDir, 'shared', 'skills', 'shared-skill-a', 'SKILL.md'),
      '---\nname: shared-skill-a\n---\n# Skill A\n',
      'utf8'
    );

    // Prepare simulated clients
    fs.mkdirSync(path.join(fakeHome, '.config', 'opencode'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.config', 'opencode', 'opencode.json'),
      JSON.stringify({ mcp: { 'context-mode': { enabled: true } } }, null, 2),
      'utf8'
    );

    fs.mkdirSync(path.join(fakeHome, '.codex', 'skills', '.system'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config', 'skills'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.gemini', 'GEMINI.md'), '# Existing Agy Rules\nKeep me!', 'utf8');

    fs.mkdirSync(path.join(fakeHome, '.workbuddy', 'skills', 'wb-local-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(fakeHome, '.workbuddy', 'skills', 'wb-local-skill', 'SKILL.md'),
      '---\nname: wb-local-skill\n---\n# Harvested from WorkBuddy\n',
      'utf8'
    );
    fs.writeFileSync(path.join(fakeHome, '.workbuddy', 'MEMORY.md'), '# Local WB Note\n- Pitfall A\n', 'utf8');

    const cfg = {
      memoryRepoPath: repoDir,
      clients: { opencode: true, codex: true, agy: true, workbuddy: true }
    };

    const res = linkAllClients(cfg, { homeDir: fakeHome });
    assert.equal(res.opencode.detected, true);
    assert.equal(res.codex.detected, true);
    assert.equal(res.agy.detected, true);
    assert.equal(res.workbuddy.detected, true);

    // 1. wb-local-skill should be harvested into shared/skills and linked to codex & agy too!
    assert.ok(fs.existsSync(path.join(repoDir, 'shared', 'skills', 'wb-local-skill', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.codex', 'skills', 'wb-local-skill', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'wb-local-skill', 'SKILL.md')));
    assert.ok(fs.lstatSync(path.join(fakeHome, '.codex', 'skills', 'shared-skill-a')).isSymbolicLink());

    // 2. .codex/skills/.system untouched
    assert.ok(fs.existsSync(path.join(fakeHome, '.codex', 'skills', '.system')));

    // 3. Agy existing GEMINI.md rules preserved + shared block injected
    const geminiMd = fs.readFileSync(path.join(fakeHome, '.gemini', 'GEMINI.md'), 'utf8');
    assert.match(geminiMd, /# Existing Agy Rules/);
    assert.match(geminiMd, /# Shared Hot Index/);

    // 4. OpenCode opencode.json preserved mcp.context-mode + added instructions & skills
    const ocJson = JSON.parse(fs.readFileSync(path.join(fakeHome, '.config', 'opencode', 'opencode.json'), 'utf8'));
    assert.equal(ocJson.mcp['context-mode'].enabled, true);
    assert.equal(ocJson.instructions.length, 1);
    assert.equal(ocJson.skills.length, 1);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});

test('git-sync commits clean changes, blocks secrets, and calculates footprint', () => {
  const repoDir = makeTempDir('mem-gitsync-test-');
  try {
    spawnSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });

    fs.mkdirSync(path.join(repoDir, 'shared', 'knowledge'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, '.gitignore'), '.local-sync-state.md\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'shared', 'MEMORY.md'), '# Hot Index\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'shared', 'knowledge', 'deep-dive.md'), 'A'.repeat(10000), 'utf8');

    const cfg = {
      memoryRepoPath: repoDir,
      deviceId: 'test-laptop',
      branch: 'main',
      notifyMode: 'silent'
    };

    const okRes = runSyncCycle(cfg, { skipLink: true, silentToast: true });
    assert.equal(okRes.ok, true);
    assert.ok(okRes.committedCount >= 3);

    const foot = analyzeMemoryFootprint(repoDir, 2048);
    assert.equal(foot.withinBudget, true);
    assert.ok(Number(foot.savedRatioPercent) > 95);

    // Now write a secret and verify sync blocks it before git commit
    const fakeSk2 = 'sk-' + 'abcdefghijklmnopqrstuvwxyz123456';
    fs.writeFileSync(path.join(repoDir, 'shared', 'bad.md'), `token: ${fakeSk2}\n`, 'utf8');
    const blockRes = runSyncCycle(cfg, { skipLink: true, silentToast: true });
    assert.equal(blockRes.ok, false);
    assert.equal(blockRes.stage, 'secret-scan');
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
});
