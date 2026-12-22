'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { StateStore } = require('../../lib/store');

function createIsolatedStore(prefix = 'ao-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const store = new StateStore({ dataDir, workspace, root: dir });
  store.load();
  // Deterministik & tidak menyentuh state asli
  store.update((s) => {
    s.settings.autoRun = false;
    s.settings.allowWrite = false;
    s.settings.allowShell = false;
    s.settings.allowNetwork = false;
    s.settings.llmProvider = 'openai';
    s.settings.model = 'mock/model';
    s.settings.fallbackModels = [];
    s.settings.llmMaxRetries = 1;
    s.settings.llmMinIntervalMs = 0;
    s.settings.llmRetryBaseMs = 1;
    s.settings.llmRetryMaxMs = 2;
    s.settings.maxToolRounds = 1;
  });
  return { dir, store, dataDir, workspace };
}

function cleanupIsolatedStore(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

module.exports = { createIsolatedStore, cleanupIsolatedStore };
