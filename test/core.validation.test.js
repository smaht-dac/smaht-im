/**
 * Coverage for the automatic-validation feature (see AGENTS.md/README.md):
 * getPortalVersion, ensureSchemaCache, checkSchemaValidationAsync,
 * runFullValidationAsync, and the __validation__ invalidation that every
 * mutation site (moveItems, reorderItems, editTypeFile, restoreBackup,
 * syncItemAsync, syncFolderAsync, pullBatchIntoFolderAsync) is expected to
 * perform. Exercised entirely against the fake `test/fixtures/bin/python`
 * (see test/helpers/env.js's SMAHT_PYTHON_BIN) — never a real Python
 * install, real snovault, or a real portal checkout.
 */

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { useTempEnv, initGitRepo, writeFolderFiles, FIXTURES_BIN } from './helpers/env.js';

const { tmpRepoRoot } = useTempEnv();
initGitRepo(tmpRepoRoot);
const core = await import('../src/core.js');

const FAKE_ENV_VARS = [
  'FAKE_VALIDATE_EXPORT_EXIT_CODE',
  'FAKE_VALIDATE_SCHEMA_OK',
  'FAKE_VALIDATE_SCHEMA_ERRORS',
  'FAKE_VALIDATE_DRYRUN_STATUS',
  'FAKE_VALIDATE_DRYRUN_REASON',
  'FAKE_VALIDATE_DRYRUN_ERRORS',
];

beforeEach(() => {
  for (const v of FAKE_ENV_VARS) delete process.env[v];
  // Each test gets a clean schema-cache dir so cache-hit/miss behavior from
  // one test can never leak into the next.
  fs.rmSync(path.join(os.homedir(), '.smaht-im', 'schema-cache'), { recursive: true, force: true });
});

function commitSomething(repoRoot) {
  fs.writeFileSync(path.join(repoRoot, 'a-file.txt'), String(Math.random()));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com' };
  execFileSync('git', ['add', '-A'], { cwd: repoRoot, env });
  execFileSync('git', ['commit', '--quiet', '-m', 'change'], { cwd: repoRoot, env });
}

describe('getPortalVersion', () => {
  test('reports the current short sha and a clean working tree', () => {
    const v = core.getPortalVersion();
    assert.equal(typeof v.sha, 'string');
    assert.ok(v.sha.length > 0);
    assert.equal(v.dirty, false);
  });

  test('reports dirty once there are uncommitted changes', () => {
    fs.writeFileSync(path.join(tmpRepoRoot, 'untracked.txt'), 'x');
    const v = core.getPortalVersion();
    assert.equal(v.dirty, true);
    fs.rmSync(path.join(tmpRepoRoot, 'untracked.txt'));
  });

  test('sha changes after a new commit', () => {
    const before = core.getPortalVersion();
    commitSomething(tmpRepoRoot);
    const after = core.getPortalVersion();
    assert.notEqual(after.sha, before.sha);
  });
});

describe('ensureSchemaCache', () => {
  test('spawns export_schemas.py on a miss and resolves to the written cache file', async () => {
    const version = core.getPortalVersion();
    const cachePath = await core.ensureSchemaCache(version);
    assert.ok(fs.existsSync(cachePath));
    assert.deepEqual(JSON.parse(fs.readFileSync(cachePath, 'utf8')), { donor: { type: 'object' } });
  });

  test('cache hit: does not re-spawn (a forced export failure is never observed once cached)', async () => {
    const version = core.getPortalVersion();
    await core.ensureSchemaCache(version);
    process.env.FAKE_VALIDATE_EXPORT_EXIT_CODE = '1';
    const cachePath = await core.ensureSchemaCache(version);
    assert.ok(fs.existsSync(cachePath));
  });

  test('concurrent calls for the same version dedup onto one in-flight spawn', async () => {
    const version = core.getPortalVersion();
    const [a, b] = await Promise.all([core.ensureSchemaCache(version), core.ensureSchemaCache(version)]);
    assert.equal(a, b);
  });

  test('rejects when export_schemas.py exits non-zero on a genuine miss', async () => {
    process.env.FAKE_VALIDATE_EXPORT_EXIT_CODE = '1';
    const version = { sha: 'neverusedbefore', dirty: false };
    await assert.rejects(() => core.ensureSchemaCache(version));
  });
});

describe('checkSchemaValidationAsync', () => {
  test('first check ever: "checking" then the real result, persisted to __validation__.schema', async () => {
    const full = core.createFolder('schema-first');
    const statuses = [];
    await new Promise((resolve) => {
      core.checkSchemaValidationAsync(full, (r) => {
        statuses.push(r.status);
        if (r.status !== 'checking') resolve();
      });
    });
    assert.deepEqual(statuses, ['checking', 'ok']);
    const saved = core.loadBranchMeta(full).__validation__.schema;
    assert.equal(saved.status, 'ok');
    assert.ok(saved.version?.sha);
  });

  test('reports status "error" with errors when the fake reports a failure', async () => {
    const full = core.createFolder('schema-error');
    process.env.FAKE_VALIDATE_SCHEMA_OK = 'false';
    process.env.FAKE_VALIDATE_SCHEMA_ERRORS = JSON.stringify([{ type: 'donor', uuid: 'd1', message: 'bad enum' }]);
    const result = await new Promise((resolve) => {
      core.checkSchemaValidationAsync(full, (r) => { if (r.status !== 'checking') resolve(r); });
    });
    assert.equal(result.status, 'error');
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].message, 'bad enum');
  });

  test('fresh cache: serves the cached result once, with no recheck', async () => {
    const full = core.createFolder('schema-fresh');
    const version = core.getPortalVersion();
    core.saveBranchMeta(full, {
      __validation__: { schema: { checked_at: new Date().toISOString(), version, status: 'ok', errors: [] } },
    });
    // If this were to recompute, it would see this and report 'error' —
    // proving a fresh cache never reaches the spawn at all.
    process.env.FAKE_VALIDATE_SCHEMA_OK = 'false';
    const calls = [];
    await new Promise((resolve) => {
      core.checkSchemaValidationAsync(full, (r) => { calls.push(r); resolve(); });
      // Give any (wrongly) spawned child a moment to have called back, so a
      // regression here would show up as a second call below rather than
      // this test finishing before it could.
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].status, 'ok');
  });

  test('stale cache (version mismatch): reports "stale" immediately with the old result, then the fresh one', async () => {
    const full = core.createFolder('schema-stale');
    core.saveBranchMeta(full, {
      __validation__: {
        schema: { checked_at: new Date().toISOString(), version: { sha: 'old0000', dirty: false }, status: 'ok', errors: [] },
      },
    });
    const calls = [];
    await new Promise((resolve) => {
      core.checkSchemaValidationAsync(full, (r) => {
        calls.push(r);
        if (r.status !== 'stale') resolve();
      });
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].status, 'stale');
    assert.equal(calls[0].version.sha, 'old0000');
    assert.equal(calls[1].status, 'ok');
    assert.notEqual(calls[1].version.sha, 'old0000');
  });
});

describe('runFullValidationAsync', () => {
  test('status "ok": onDone reports success, persists to __validation__.full', async () => {
    const full = core.createFolder('dryrun-ok');
    process.env.FAKE_VALIDATE_DRYRUN_STATUS = 'ok';
    const result = await new Promise((resolve) => {
      core.runFullValidationAsync(full, () => {}, resolve);
    });
    assert.equal(result.success, true);
    assert.equal(result.status, 'ok');
    assert.equal(core.loadBranchMeta(full).__validation__.full.status, 'ok');
  });

  test('status "error": onDone reports failure with errors, persisted', async () => {
    const full = core.createFolder('dryrun-error');
    process.env.FAKE_VALIDATE_DRYRUN_STATUS = 'error';
    process.env.FAKE_VALIDATE_DRYRUN_ERRORS = JSON.stringify([{ message: 'broken link' }]);
    const lines = [];
    const result = await new Promise((resolve) => {
      core.runFullValidationAsync(full, (l) => lines.push(l), resolve);
    });
    assert.equal(result.success, false);
    assert.equal(result.status, 'error');
    assert.equal(result.errors[0].message, 'broken link');
    assert.ok(lines.some((l) => l.startsWith('CHECK:') || l.startsWith('ERROR:')), 'should have streamed raw loader output lines');
  });

  test('status "unavailable": onDone reports the reason, never "error"', async () => {
    const full = core.createFolder('dryrun-unavailable');
    process.env.FAKE_VALIDATE_DRYRUN_STATUS = 'unavailable';
    process.env.FAKE_VALIDATE_DRYRUN_REASON = 'Postgres not reachable at localhost:5432';
    const result = await new Promise((resolve) => {
      core.runFullValidationAsync(full, () => {}, resolve);
    });
    assert.equal(result.success, false);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.unavailableReason, 'Postgres not reachable at localhost:5432');
  });
});

describe('__validation__ invalidation on mutation', () => {
  const seedValidation = (full) => {
    core.saveBranchMeta(full, {
      __validation__: { schema: { checked_at: new Date().toISOString(), version: { sha: 'x', dirty: false }, status: 'ok', errors: [] } },
    });
  };

  test('moveItems nulls __validation__ on both source and destination', () => {
    const src = core.createFolder('inval-move-src');
    const dst = core.createFolder('inval-move-dst');
    writeFolderFiles(path.join(core.BRANCHES_BASE, src), { donor: [{ uuid: 'd1' }] });
    seedValidation(src);
    seedValidation(dst);
    core.moveItems(new Set(['d1']), src, dst, 'donor');
    assert.equal(core.loadBranchMeta(src).__validation__, null);
    assert.equal(core.loadBranchMeta(dst).__validation__, null);
  });

  test('reorderItems nulls __validation__', () => {
    const full = core.createFolder('inval-reorder');
    writeFolderFiles(path.join(core.BRANCHES_BASE, full), { donor: [{ uuid: 'd1' }, { uuid: 'd2' }] });
    seedValidation(full);
    core.reorderItems(full, 'donor', new Set(['d2']), 'd1', 'before');
    assert.equal(core.loadBranchMeta(full).__validation__, null);
  });

  test('restoreBackup nulls __validation__', () => {
    const full = core.createFolder('inval-restore');
    writeFolderFiles(path.join(core.BRANCHES_BASE, full), { donor: [{ uuid: 'd1' }] });
    const backupId = core.backupFolder(full, 'snapshot');
    seedValidation(full);
    core.restoreBackup(full, backupId);
    assert.equal(core.loadBranchMeta(full).__validation__, null);
  });

  test('editTypeFile nulls __validation__', () => {
    process.env.EDITOR = path.join(FIXTURES_BIN, 'fake-editor');
    const full = core.createFolder('inval-edit');
    writeFolderFiles(path.join(core.BRANCHES_BASE, full), { donor: [{ uuid: 'd1' }] });
    seedValidation(full);
    const result = core.editTypeFile(full, 'donor');
    assert.equal(result.edited, true);
    assert.equal(core.loadBranchMeta(full).__validation__, null);
    delete process.env.EDITOR;
  });

  test('syncItemAsync nulls __validation__', async () => {
    const full = core.createFolder('inval-syncitem');
    writeFolderFiles(path.join(core.BRANCHES_BASE, full), { donor: [{ uuid: 'd1', status: 'in review' }] });
    seedValidation(full);

    const keysFile = path.join(os.homedir(), '.smaht-keys.json');
    fs.writeFileSync(keysFile, JSON.stringify({ data: { key: 'k', secret: 's', server: 'https://x.example' } }));
    const realFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ '@graph': [{ uuid: 'd1', status: 'released' }] }) });
    try {
      await new Promise((resolve) => {
        core.syncItemAsync(full, 'donor', 'd1', 'data', (ok) => { assert.equal(ok, true); resolve(); });
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(core.loadBranchMeta(full).__validation__, null);
  });
});
