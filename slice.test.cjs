'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { run } = require('./slice.cjs');
const sample = ['--file', 'examples/dispatch.txt'];
const digest = data => createHash('sha256').update(data).digest('hex');

function cli(cwd, args, expected = 0, budget = 4096) {
  const child = spawnSync(process.execPath, [require.resolve('./slice.cjs'), ...args],
    { cwd, windowsHide: true, timeout: 8000 });
  assert.equal(child.status, expected, child.stderr.toString());
  assert.ok(child.stdout.length <= budget);
  if (expected === 1) {
    assert.equal(child.stdout.length, 0);
    assert.doesNotMatch(child.stderr.toString(), /private|person|localPath/i);
    return;
  }
  assert.equal(child.stderr.length, 0);
  const packet = JSON.parse(child.stdout);
  if (expected === 2) {
    assert.equal(packet.status, 'spill');
    assert.ok(!('records' in packet));
  } else {
    assert.ok(['partial', 'full'].includes(packet.status));
    assert.equal(packet.untrustedData, true);
  }
  return packet;
}

function project(t, body) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'slice-case-')));
  fs.writeFileSync(path.join(cwd, 'notes.txt'), body);
  t.after(() => {
    for (const entry of fs.readdirSync(cwd)) fs.unlinkSync(path.join(cwd, entry));
    fs.rmdirSync(cwd);
  });
  return cwd;
}

test('literal IDs match complete tokens and include later corrections', () => {
  const report = cli(__dirname, [...sample, '--query', 'r-24', '--context', '0', '--bytes', '512'], 0, 512);
  assert.equal(report.status, 'partial');
  assert.deepEqual(report.records.map(r => r.line), [3, 9, 10]);
  assert.deepEqual(report.omitted, [[1, 2], [4, 8], [11, 12]]);
  assert.match(report.records[1].text, /B7/);
  assert.match(report.records[2].text, /twelve/);
});

test('repeated literals and line pins retain all matching lines in document order', () => {
  const result = cli(__dirname, [...sample, '--require', 'R-24', '--line', '10',
    '--require', 'notes', '--line', '4', '--context', '0']);
  assert.deepEqual(result.records.map(r => r.line), [1, 3, 4, 7, 9, 10, 12]);
  assert.deepEqual(result.omitted, [[2, 2], [5, 6], [8, 8], [11, 11]]);
});

test('unresolved selectors never produce a plausible partial answer', () => {
  for (const args of [['--query', 'R-2'], ['--require', 'r-24'], ['--line', '13'],
    ['--query', 'Does R-24 never appear?'], ['--query', 'R-24', '--require', 'absent']]) {
    const r = cli(__dirname, [...sample, ...args], 2);
    assert.match(r.reason, /^unresolved/);
  }
});

test('a full reread round-trips UTF-8, byte order mark, line endings and trailing blanks', t => {
  const original = '\ufeffFirst line\r\n雪 📝\rLast\n\n';
  const cwd = project(t, original);
  const packet = cli(cwd, ['--file', 'notes.txt', '--full', '--expect', digest(original)]);
  assert.equal(packet.status, 'full');
  assert.equal(packet.sha256, digest(original));
  assert.equal(packet.sourceBytes, Buffer.byteLength(original));
  assert.equal(packet.lineCount, 4);
  assert.equal(packet.records.map(r => r.text).join(''), original);
  assert.deepEqual(packet.omitted, []);
});

test('changes in omitted lines invalidate a pinned reread', t => {
  const cwd = project(t, 'old\nfixed\n');
  const args = ['--file', 'notes.txt', '--line', '2', '--context', '0'];
  const packet = cli(cwd, args);
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'new\nfixed\n');
  const next = cli(cwd, [...args, '--expect', packet.sha256], 2);
  assert.equal(next.reason, 'source-changed');
  assert.doesNotMatch(JSON.stringify(next), /fixed/);
});

test('wire limits include escaping, metadata, omitted ranges and final newline', t => {
  const body = Array.from({ length: 30 }, (_, i) => 'row ' + i + ' "雪" \\ '.repeat(i + 1)).join('\n');
  const cwd = project(t, body);
  for (const budget of [512, 760, 1000, 2048, 4096, 65536]) {
    const out = cli(cwd, ['--file', 'notes.txt', '--line', '4', '--context', '8', '--bytes', String(budget)], 0, budget);
    const selected = out.records.map(r => r.line);
    assert.ok(selected.includes(4));
    for (let i = 1; i <= 30; i++) {
      assert.equal(selected.includes(i), !out.omitted.some(([lo, hi]) => i >= lo && i <= hi));
    }
  }
});

test('no silent loss when a single source line or the set of all matches exceeds the budget', t => {
  const cwd = project(t, 'word '.repeat(1000) + '\n' + 'identified\n'.repeat(45));
  for (const args of [['--full'], ['--line', '1'], ['--require', 'identified']]) {
    const r = cli(cwd, ['--file', 'notes.txt', '--bytes', '512', ...args], 2, 512);
    assert.equal(r.reason, 'budget');
  }
});

test('rejects parent references, protected names, absolute paths and hard links', t => {
  const cwd = project(t, 'Read me');
  const source = path.join(cwd, 'notes.txt');
  fs.linkSync(source, path.join(cwd, 'linked.txt'));
  for (const name of ['../notes.txt', 'private/notes.txt', '.hidden.txt', 'notes.txt', source, 'linked.txt']) {
    assert.equal(cli(cwd, ['--file', name], 2).reason, 'source-unavailable');
  }
});

test('rejects directory links and Windows junctions', t => {
  const cwd = project(t, 'Read me');
  const linked = path.join(cwd, 'alias');
  const source = project(t, 'Read me');
  fs.symlinkSync(source, linked, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    assert.equal(cli(cwd, ['--file', 'alias/notes.txt'], 2).reason, 'source-unavailable');
  } finally {
    if (process.platform === 'win32') fs.rmdirSync(linked);
    else fs.unlinkSync(linked);
  }
});

test('protected information on an omitted line withholds all records', t => {
  const cwd = project(t, 'allowed\n' + ['person', 'example.invalid'].join('@') + '\n');
  const result = cli(cwd, ['--file', 'notes.txt', '--line', '1', '--context', '0'], 2);
  assert.equal(result.reason, 'restricted-content');
  assert.doesNotMatch(JSON.stringify(result), /allowed|person/);
});

test('binary, invalid UTF-8 and oversized files yield no excerpt', t => {
  const cwd = project(t, 'placeholder');
  for (const body of [Buffer.from([0x00]), Buffer.from([0xff]), 'a'.repeat(1048577), '\n'.repeat(32769)]) {
    fs.writeFileSync(path.join(cwd, 'notes.txt'), body);
    cli(cwd, ['--file', 'notes.txt'], 2);
  }
});

test('argument errors do not echo local paths or selectors', () => {
  for (const flags of [['--bytes', '511'], ['--line', '0'], ['--full', '--query', 'anything'],
    ['--file', 'localPath.txt'], ['--expect', 'x'], ['--unknown-private']]) {
    cli(__dirname, [...sample, ...flags], 1);
  }
});

test('library entry point resolves files relative to the invoking directory', () => {
  const relative = path.relative(process.cwd(), path.join(__dirname, sample[1]));
  if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
    assert.equal(run(['--file', relative, '--query', 'approved correction', '--context', '0']).records[0].line, 9);
  }
});
