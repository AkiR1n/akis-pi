#!/usr/bin/env node
// Cross-platform CI hygiene & version-consistency check for akis-pi.
// Runs on Linux, Windows, and macOS with zero external dependencies.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function fail(msg) {
  failures.push(msg);
  console.error(`FAIL: ${msg}`);
}

// 1. manifest.json <-> docs/versions.json single-source consistency
const manifestPath = path.join(root, 'manifest.json');
const versionsPath = path.join(root, 'docs', 'versions.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (!fs.existsSync(versionsPath)) {
  fail('docs/versions.json is missing; run export-akis-pi.mjs --apply');
} else {
  const versions = JSON.parse(fs.readFileSync(versionsPath, 'utf8'));
  const expected = {};
  for (const c of manifest.components ?? []) {
    if (c?.id && c?.version) expected[c.id] = c.version;
  }
  const actual = versions.components ?? {};
  for (const [id, ver] of Object.entries(expected)) {
    if (actual[id] !== ver) {
      fail(`docs/versions.json mismatch for ${id}: expected ${ver}, got ${actual[id]}`);
    }
  }
  for (const id of Object.keys(actual)) {
    if (!(id in expected)) {
      fail(`docs/versions.json has extra unknown component: ${id}`);
    }
  }
}

// 2. Windows PowerShell scripts must remain strictly 7-bit ASCII (PS 5.1 ANSI safety)
const winDir = path.join(root, 'tests', 'windows');
if (fs.existsSync(winDir)) {
  for (const entry of fs.readdirSync(winDir)) {
    if (!entry.endsWith('.ps1')) continue;
    const buf = fs.readFileSync(path.join(winDir, entry));
    let bad = 0;
    for (const byte of buf) {
      if (byte >= 128) bad++;
    }
    if (bad > 0) fail(`tests/windows/${entry} contains ${bad} non-ASCII byte(s)`);
  }
}

// 3. Repository-wide secret & personal-path hygiene check
const SKIP_DIRS = new Set(['.git', 'node_modules', 'assets']);
const SKIP_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.pdf', '.svg', '.woff2']);
const SECRET_RULES = [
  { id: 'private-key', rx: /-----BEGIN [A-Z ]*PRIVATE KEY/ },
  { id: 'gh-token', rx: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { id: 'openai-sk', rx: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { id: 'hardcoded-home-pi', rx: /(?:\/Users\/(?!(?:<|your|alice|bob|test|user|username|runner)\b)[A-Za-z0-9._-]+\/\.pi\b|[A-Za-z]:\\Users\\(?!(?:<|your|alice|bob|test|user|username|runner)\b)[A-Za-z0-9._-]+\\\.pi\b)/ },
];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (SKIP_EXTS.has(ext)) continue;
    const rel = path.relative(root, full).replace(/\\/g, '/');
    // Skip this script itself (contains regex patterns)
    if (rel === 'scripts/ci-check.mjs') continue;
    const content = fs.readFileSync(full, 'utf8');
    for (const rule of SECRET_RULES) {
      if (rule.rx.test(content)) {
        fail(`Hygiene rule "${rule.id}" triggered in ${rel}`);
      }
    }
  }
}
walk(root);

if (failures.length > 0) {
  console.error(`\nci-check FAILED (${failures.length} issue(s))`);
  process.exit(1);
}
console.log(`ci-check PASS: manifest/versions synced (${(manifest.components ?? []).length} components), Windows PS1 ASCII-only, 0 hygiene hits.`);
