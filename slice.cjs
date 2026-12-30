#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');

const help = [
  'node slice.cjs --file PATH [--bytes N] [--expect SHA256]',
  '  --require TEXT  Keep every line containing this exact literal. Repeatable.',
  '  --line N        Keep a specific one-based line. Repeatable.',
  '  --query WORDS   Keep all lines containing all complete terms, ignoring case.',
  '  --context N     Add up to N neighboring lines per side where space allows.',
  '  --full          Require the whole file. Use without selectors.',
  'Use a direct relative path under the current project. The default budget is 4096 bytes.',
  'Exit 0 means evidence, 2 means spill, and 1 means invalid arguments.'
].join('\n');

const size = value => Buffer.byteLength(JSON.stringify(value)) + 1;
const sensitive = /(?:\b(?:password|api[_ -]?key|authorization|access[_ -]?token|private[_ -]?key|client[_ -]?secret)\b["']?\s*[:=]|\bBearer\s+\S+|-----BEGIN [A-Z ]{1,40}PRIVATE KEY-----|[\w.+-]@[\w.-]{1,253}\.[a-z]{2,}|(?:^|\s)(?:[a-z]:[\\/]users[\\/]|\/(?:home|Users)\/))/im;
const spill = (reason, meta = {}) => ({
  status: 'spill', reason, ...meta,
  next: 'Check the approved original. Omitted material cannot prove absence.'
});

function argumentsFor(args) {
  const str = { type: 'string' };
  const repeated = { ...str, multiple: true, default: [] };
  const { values: options, tokens } = parseArgs({ args, tokens: true, options: {
    file: str, bytes: str, expect: str, query: str, context: str,
    line: repeated, require: repeated, full: { type: 'boolean' }
  } });
  const once = new Set();
  for (const token of tokens) {
    if (token.kind !== 'option' || ['require', 'line'].includes(token.name)) continue;
    if (once.has(token.name)) throw Error();
    once.add(token.name);
  }
  function integer(value, min, max) {
    if (!/^(?:0|[1-9]\d*)$/.test(value) || Number(value) < min || Number(value) > max) throw Error();
    return Number(value);
  }
  const literals = [...options.require];
  if (options.query !== undefined) literals.push(options.query);
  if (!options.file || literals.length > 32 || options.line.length > 256 ||
      literals.some(s => !s.trim() || Buffer.byteLength(s) > 512 || /[\r\n\0]/.test(s)) ||
      (options.expect !== undefined && !/^[a-f0-9]{64}$/i.test(options.expect)) ||
      (options.full && (options.context !== undefined || literals.length || options.line.length))) throw Error();
  return { ...options, expect: options.expect?.toLowerCase(),
    line: options.line.map(n => integer(n, 1, 1048576)),
    bytes: integer(options.bytes ?? '4096', 512, 65536),
    context: integer(options.context ?? '1', 0, 8) };
}

function readFile(file) {
  const parts = file.split(/[\\/]/);
  if (!/\.(?:txt|md|markdown|json|jsonl|csv|log|js|cjs|mjs|ts|py|css|html)$/i.test(file) ||
      parts.some(part => !part || /^[.]|[. ]$|[:\p{Cc}]/u.test(part) ||
        /^(?:private|credentials?|secrets?|node_modules|con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) throw Error();
  const base = fs.realpathSync(process.cwd());
  let target = base;
  for (const part of parts) {
    target = path.join(target, part);
    if (fs.lstatSync(target).isSymbolicLink()) throw Error();
  }
  const rel = path.relative(base, fs.realpathSync(target));
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep)[0] === '..') throw Error();
  const before = fs.lstatSync(target);
  if (!before.isFile() || before.nlink !== 1 || before.size > 1048576) throw Error();
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    function verify() {
      const current = fs.fstatSync(fd);
      for (const key of ['dev', 'ino', 'mtimeMs', 'ctimeMs', 'size', 'nlink']) {
        if (before[key] !== current[key]) throw Error();
      }
    }
    verify();
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) throw Error();
      offset += n;
    }
    verify();
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

const terms = s => s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_]+(?:[-/][\p{L}\p{N}_]+)*/gu) || [];

function extract(o) {
  if ([...o.require, o.query || ''].some(s => sensitive.test(s))) return spill('restricted-selector');
  let bytes, text;
  try {
    bytes = readFile(o.file);
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return spill('source-unavailable');
  }
  if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(text) || sensitive.test(text)) return spill('restricted-content');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (o.expect && o.expect !== sha256) return spill('source-changed');
  // Preserve every terminator, including CRLF, and any initial UTF-8 marker.
  const lines = [];
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g)) {
    if (lines.length >= 32768) return spill('too-many-lines', { sha256, sourceBytes: bytes.length });
    lines.push(match[0]);
  }
  const meta = { sha256, sourceBytes: bytes.length, lineCount: lines.length };
  const selected = new Map();
  let payload = 0;
  function add(n) {
    if (selected.has(n)) return true;
    const record = { line: n, text: lines[n - 1] };
    payload += size(record);
    selected.set(n, record);
    return payload <= o.bytes;
  }
  for (const n of o.line) {
    if (n > lines.length) return spill('unresolved-line', meta);
    if (!add(n)) return spill('budget', meta);
  }
  const query = o.query && terms(o.query);
  if (query && !query.length) return spill('unresolved-query', meta);
  const found = new Set();
  let matchedQuery = false;
  const whole = o.full || !(o.require.length || o.line.length || query);
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    let keep = whole;
    for (const literal of o.require) {
      if (row.includes(literal)) {
        found.add(literal);
        keep = true;
      }
    }
    if (query) {
      const seen = new Set(terms(row));
      if (query.every(term => seen.has(term))) keep = matchedQuery = true;
    }
    if (keep && !add(i + 1)) return spill('budget', meta);
  }
  if (o.require.some(s => !found.has(s))) return spill('unresolved-literal', meta);
  if (query && !matchedQuery) return spill('unresolved-query', meta);

  function packet() {
    const records = [...selected.values()].sort((a, b) => a.line - b.line);
    const omitted = [];
    let first = 1;
    for (const r of records) {
      if (first < r.line) omitted.push([first, r.line - 1]);
      first = r.line + 1;
    }
    if (first <= lines.length) omitted.push([first, lines.length]);
    return { status: omitted.length ? 'partial' : 'full', ...meta,
      untrustedData: true, omitted, records };
  }
  const primary = packet();
  if (size(primary) > o.bytes) return spill('budget', meta);
  if (!o.context || primary.status === 'full') return primary;

  // Try closer neighbors first. A new neighbor never splits an omitted range.
  const spare = o.bytes - size(primary);
  let used = 0;
  for (let d = 1; d <= o.context; d++) {
    for (const { line } of primary.records) {
      for (const n of [line - d, line + d]) {
        if (n < 1 || n > lines.length || selected.has(n)) continue;
        if (!selected.has(n - 1) && !selected.has(n + 1)) continue;
        const row = lines[n - 1];
        if (row.length > spare - used) continue;
        const cost = size({ line: n, text: row }) + 1;
        if (used + cost <= spare) {
          used += cost;
          add(n);
        }
      }
    }
  }
  const result = packet();
  return size(result) <= o.bytes ? result : primary;
}

function run(args) {
  const options = argumentsFor(args);
  return extract(options);
}

module.exports = { run };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') console.log(help);
  else {
    try {
      const report = run(args);
      process.stdout.write(JSON.stringify(report) + '\n');
      if (report.status === 'spill') process.exitCode = 2;
    } catch {
      process.stderr.write('Check the arguments. Run node slice.cjs --help for usage.\n');
      process.exitCode = 1;
    }
  }
}
