import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { checkMarkdown } from '../src/check.ts';
import { readSpec } from '../src/openapi.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const routes = readSpec(read('fixtures/openapi.json'));
const run = (name: string) => checkMarkdown(read(`fixtures/docs/${name}.md`), routes);
const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', '--spec', 'fixtures/openapi.json', ...args], { cwd: root, encoding: 'utf8' });

test('clean examples all match, on the right lines', () => {
  const found = run('clean');
  assert.deepEqual(found.map((f) => [f.line, f.status, f.matched]), [
    [4, 'ok', 'GET /shipments'], [5, 'ok', 'GET /rates'], [7, 'ok', 'GET /shipments'],
    [11, 'ok', 'DELETE /shipments/{shipmentId}'], [15, 'ok', 'POST /shipments'], [18, 'ok', 'GET /shipments/{shipmentId}'],
  ]);
  assert.match(found[5]!.messages.join(), /host was not checked/);
  assert.match(found[4]!.messages.join(), /body was not checked/);
});

test('every broken example is a mismatch with a useful reason', () => {
  const found = run('broken');
  const reasons = [/PUT is not in the spec/, /closest is \/shipments\/\{shipmentId\}/, /did you mean "page_size"/, /"to" is missing/, /-d makes curl send POST; add -G/, /outside every server base path/, /"format" is missing/, /put the URL in quotes/];
  assert.equal(found.length, reasons.length);
  found.forEach((f, i) => { assert.equal(f.status, 'mismatch', f.command); assert.match(f.messages.join(), reasons[i]!); });
});

test('nothing uncertain is reported as a match', () => {
  const found = run('ambiguous');
  const reasons = [/comes from a variable/, /not a server in the spec/, /spread across the query/, /method comes from a variable/, /could be/, /more than one path fits/, /not known to this tool/, /globbing/, /does not list HEAD/, /run through "xargs"/, /command substitution/];
  assert.equal(found.length, reasons.length);
  found.forEach((f, i) => { assert.equal(f.status, 'unverified', f.command); assert.match(f.messages.join(), reasons[i]!); });
});

test('exit codes keep "unverified" apart from "fine"', () => {
  assert.equal(cli('fixtures/docs/clean.md').status, 0);
  assert.equal(cli('fixtures/docs').status, 1);
  assert.equal(cli('fixtures/docs/ambiguous.md').status, 3);
  assert.equal(cli('--allow-unverified', 'fixtures/docs/ambiguous.md').status, 0);
  assert.equal(cli('fixtures/no-curl.md').status, 3); // no curl examples is not a pass
});

test('unsupported specs are refused', () => {
  assert.throws(() => readSpec('{"swagger":"2.0"}'), /Swagger 2.0 is not/);
  assert.throws(() => readSpec('openapi: 3.1.0'), /YAML is not supported/);
});
