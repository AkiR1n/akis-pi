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

// 4. Patch authorship gate: every exported vendor patch must use the sanctioned public
// authorship identity (preventing accidental unrewritten local/private commit authors,
// including lowercase git-mailinfo in-body `from:` overrides, arbitrary `*-by:` trailers
// such as `Reported-by:`, RFC 2822 folded continuation headers, and any email-bearing
// commit header). Rejected values are redacted from error messages so CI logs never echo
// private addresses.
const EXPECTED_PATCH_AUTHOR = 'AkiyamaRin <akir1n@outlook.com>';
const patchDir = path.join(root, 'modules', 'memory', 'patches');
if (fs.existsSync(patchDir)) {
  for (const entry of fs.readdirSync(patchDir).sort()) {
    if (!entry.endsWith('.patch')) continue;
    const lines = fs.readFileSync(path.join(patchDir, entry), 'utf8').replace(/\r\n/g, '\n').split('\n');
    let fromCount = 0;
    let inHeaderBlock = true;
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (/^diff --git /.test(line)) break;
      if (line === '') {
        inHeaderBlock = false;
        i += 1;
        continue;
      }
      const match = /^([A-Za-z][A-Za-z0-9-]*):(.*)$/.exec(line);
      if (!match) {
        i += 1;
        continue;
      }
      // Unfold RFC 2822 continuation lines (leading space/tab) belonging to this logical header.
      const startLine = i + 1;
      const rawLines = [line];
      let j = i + 1;
      while (j < lines.length && /^[ \t]+/.test(lines[j]) && !/^diff --git /.test(lines[j])) {
        rawLines.push(lines[j]);
        j += 1;
      }
      const [, rawTag] = match;
      const unfoldedVal = rawLines
        .map((l, idx) => (idx === 0 ? l.slice(rawTag.length + 1) : l))
        .join(' ')
        .trim();
      i = j;
      if (/^(subject|date|message-id|in-reply-to|references)$/i.test(rawTag)) continue;
      const isFrom = /^from$/i.test(rawTag);
      const isByTrailer = /^[A-Za-z][A-Za-z0-9-]*-by$/i.test(rawTag);
      const isKnownIdentityHeader = /^(author|sender|cc|bcc|to|reply-to|return-path|committer)$/i.test(rawTag);
      const hasAngleEmail = /<[^>\s]+@[^>\s]+>/.test(unfoldedVal);
      const hasBareEmail = /(?:^|[\s<,(])[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)*[A-Za-z][A-Za-z0-9-]*(?:$|[\s>,;)])/.test(unfoldedVal);
      const isAuthorHeader =
        isFrom ||
        isByTrailer ||
        hasAngleEmail ||
        (inHeaderBlock && (isKnownIdentityHeader || hasBareEmail)) ||
        (isKnownIdentityHeader && hasBareEmail);
      if (!isAuthorHeader) continue;
      if (isFrom) fromCount += 1;
      const canonicalTag = isByTrailer
        ? rawTag[0].toUpperCase() + rawTag.slice(1).toLowerCase()
        : rawTag
            .split('-')
            .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : ''))
            .join('-');
      if (rawLines.length !== 1 || rawLines[0] !== `${canonicalTag}: ${EXPECTED_PATCH_AUTHOR}`) {
        fail(`Patch modules/memory/patches/${entry}:${startLine} has non-canonical ${canonicalTag} header (redacted)`);
      }
    }
    if (fromCount === 0) {
      fail(`Patch modules/memory/patches/${entry} is missing a From: header`);
    }
  }
}

if (failures.length > 0) {
  console.error(`\nci-check FAILED (${failures.length} issue(s))`);
  process.exit(1);
}
console.log(`ci-check PASS: manifest/versions synced (${(manifest.components ?? []).length} components), Windows PS1 ASCII-only, 0 hygiene hits.`);
