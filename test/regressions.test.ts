// Defects found by a black-box review on 24 Dec 2026. Each has a control, so a broken fixture cannot pass for a fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMarkdown, type Finding } from '../src/check.ts';
import { readSpec } from '../src/openapi.ts';

const ROOT = [{ url: 'https://api.green.example/v2' }];
const GET = { get: { responses: {} } };
const PLANTS = 'curl https://api.green.example/v2/plants';
const spec = (paths: object, extra: object = {}) => readSpec(JSON.stringify({ openapi: '3.1.0', servers: ROOT, paths, ...extra }));
const check = (routes: ReturnType<typeof readSpec>, ...code: string[]): Finding[] => checkMarkdown(['```bash', ...code, '```'].join('\n'), routes);
/** One request in, one status out, with a reason that must be shown. */
const expect = (routes: ReturnType<typeof readSpec>, code: string, status: Finding['status'], reason?: RegExp) => {
  const found = check(routes, code);
  assert.deepEqual(found.map((f) => f.status), [status], `${code}\n${JSON.stringify(found, null, 1)}`);
  if (reason) assert.match(found[0]!.messages.join('\n'), reason, code);
};

test('D1: a server variable must be one of its allowed values', () => {
  const inPath = spec({ '/plants': GET }, { servers: [{ url: 'https://api.green.example/{v}', variables: { v: { default: 'v2', enum: ['v2', 'v3'] } } }] });
  expect(inPath, 'curl https://api.green.example/v3/plants', 'ok');
  expect(inPath, 'curl https://api.green.example/v1/plants', 'mismatch', /"v1" is not an allowed value.*v2, v3/);
  expect(inPath, 'curl "https://api.green.example/$V/plants"', 'unverified', /server variable "v"/);
  expect(inPath, "curl 'https://api.green.example/{v}/plants'", 'unverified', /server variable "v"/);

  const inHost = spec({ '/plants': GET }, { servers: [{ url: 'https://{region}.green.example', variables: { region: { default: 'eu', enum: ['eu', 'us'] } } }] });
  expect(inHost, 'curl https://us.green.example/plants', 'ok');
  expect(inHost, 'curl https://US.green.example/plants', 'ok');
  expect(inHost, 'curl https://mars.green.example/plants', 'unverified', /"mars" is not an allowed value.*eu, us/);

  const free = spec({ '/plants': GET }, { servers: [{ url: 'https://{tenant}.green.example', variables: { tenant: { default: 'demo' } } }] });
  expect(free, 'curl https://anything.green.example/plants', 'ok');
});

test('D2: a parameter the tool cannot read may be required, so it is never a match', () => {
  const tenant = { name: 'tenant', in: 'query', required: true, schema: { type: 'string' } };
  const using = (parameters: unknown, components: object = {}) => spec({ '/plants': { get: { parameters, responses: {} } } }, { components });
  const local = using([{ $ref: '#/components/parameters/T' }], { parameters: { T: tenant } });
  expect(local, PLANTS, 'mismatch', /"tenant" is missing/);
  expect(local, `curl 'https://api.green.example/v2/plants?tenant=1'`, 'ok');

  const external = using([{ $ref: 'common.json#/T' }]);
  expect(external, PLANTS, 'unverified', /external \$ref common\.json/);
  expect(external, `curl 'https://api.green.example/v2/plants?tenant=1'`, 'unverified', /external \$ref/);
  expect(using([{ $ref: '#/components/parameters/Gone' }]), PLANTS, 'unverified', /missing \$ref/);
  expect(spec({ '/plants': { parameters: [{ $ref: 'common.json#/T' }], ...GET } }), PLANTS, 'unverified', /external \$ref/);
  // Malformed parameter lists were also passed over in silence, or crashed.
  expect(using('oops'), PLANTS, 'unverified', /not a list/);
  expect(using([null]), PLANTS, 'unverified', /no name or location/);
  expect(using([{}]), PLANTS, 'unverified', /no name or location/);
  // Unreadable header parameters by name are still just headers.
  expect(using([{ name: 'X-Trace', in: 'header', required: true }]), PLANTS, 'ok');
});

test('D2: a schema the tool cannot read only matters when it could change the names', () => {
  const using = (p: object) => spec({ '/plants': { get: { parameters: [{ name: 'filter', in: 'query', ...p }], responses: {} } } });
  const withFilter = `curl 'https://api.green.example/v2/plants?filter=a'`;
  expect(using({ schema: { type: 'string' } }), withFilter, 'ok');
  expect(using({ schema: { $ref: 'x.json' } }), PLANTS, 'ok');
  expect(using({ schema: { $ref: 'x.json' } }), withFilter, 'unverified', /schema/);
  expect(using({ schema: { $ref: 'x.json' }, required: true }), PLANTS, 'unverified', /schema/);
  expect(using({ schema: { type: 'object' }, required: true }), PLANTS, 'unverified', /spread across the query/);
  expect(using({ schema: { allOf: [{ type: 'object' }] } }), `curl 'https://api.green.example/v2/plants?city=a'`, 'unverified', /spread across the query/);
});

test('D4: servers on a path or an operation replace the ones above them', () => {
  const READ = [{ url: 'https://read.green.example/v3' }];
  const plain = spec({ '/plants': GET });
  expect(plain, PLANTS, 'ok');
  for (const [level, item] of [['operation', { get: { servers: READ, responses: {} } }], ['path', { servers: READ, ...GET }]] as const) {
    // The second path keeps the root host in use, so the override cannot be mistaken for an unknown host.
    const routes = spec({ '/plants': item, '/health': GET });
    expect(routes, 'curl https://read.green.example/v3/plants', 'ok');
    expect(routes, PLANTS, 'unverified', /own servers.*read\.green\.example/);
    expect(routes, 'curl https://api.green.example/v2/health', 'ok');
    assert.equal(check(spec({ '/plants': item }), PLANTS)[0]!.status, 'unverified', level);
  }
  // Only GET moved: POST still lives on the root server.
  const split = spec({ '/plants': { get: { servers: READ, responses: {} }, post: { responses: {} } } });
  expect(split, 'curl -X POST https://api.green.example/v2/plants', 'ok');
  expect(split, 'curl -X POST https://read.green.example/v3/plants', 'unverified');
  // /plants/search exists but on another server, so /plants/{id} must not claim it.
  const shadow = spec({ '/plants/search': { get: { servers: READ, responses: {} } }, '/plants/{id}': GET });
  expect(shadow, 'curl https://api.green.example/v2/plants/p1', 'ok');
  expect(shadow, 'curl https://api.green.example/v2/plants/search', 'unverified', /own servers/);
});

const PLAIN = spec({ '/plants': { ...GET, post: { responses: {} } }, '/plants/{id}': GET, '/health': GET });
const API = 'https://api.green.example/v2';
const statuses = (...code: string[]) => check(PLAIN, ...code).map((f) => f.status);

test('D3: brackets around a command are not part of its URL', () => {
  expect(PLAIN, PLANTS, 'ok');
  expect(PLAIN, `(cd /tmp && ${PLANTS})`, 'ok');
  expect(PLAIN, `(${PLANTS}) > out.json`, 'ok');
  expect(PLAIN, `(curl ${API}/nope)`, 'mismatch', /the path \/nope is not/);
  // Read as "a curl we do not follow", the same as $(…).
  expect(PLAIN, `diff <(${PLANTS}) saved.json`, 'unverified', /process substitution/);
  expect(PLAIN, `cat list | tee >(curl ${API}/nope)`, 'unverified', /process substitution/);
  assert.deepEqual(statuses(`curl -d @<(echo ')') ${API}/plants`), ['ok']);
  // Quoted brackets belong to the URL; unquoted ones inside a word are a shell error.
  expect(PLAIN, `curl "${API}/plants/a(1)"`, 'ok');
  expect(PLAIN, `curl ${API}/plants/a(1)`, 'unverified', /unquoted \(/);
  // Function definitions and arrays still read as before.
  expect(PLAIN, `get() { curl ${API}/nope; }`, 'unverified', /run through/);
  assert.deepEqual(statuses("args=(-H 'A: b')", PLANTS), ['ok']);
  expect(PLAIN, `cmd=(curl ${API}/nope)`, 'unverified', /array/);
});

test('D5: a curl the tool cannot follow is reported, not left out', () => {
  const hidden = [
    `bash -c 'curl ${API}/nope'`, `sh -c "curl $URL"`, `ssh host "cd /srv && curl -s ${API}/nope"`, `eval "curl ${API}/nope"`,
    `docker run --rm curlimages/curl ${API}/nope`, `watch 'curl ${API}/nope'`, `echo ${API}/nope | xargs /usr/bin/curl`,
    `echo 'curl ${API}/nope' | sh`, `bash <<'EOS'\ncurl ${API}/nope\nEOS`, `cat <<EOS | sh\ncurl ${API}/nope\nEOS`,
  ];
  for (const code of hidden) {
    expect(PLAIN, code, 'unverified');
    assert.deepEqual(statuses(PLANTS, code), ['ok', 'unverified'], `after a good example: ${code}`);
  }
  // Kept for later in an alias or a variable.
  for (const code of [`alias c="curl ${API}/nope"`, `CMD="curl ${API}/nope"`, `export CMD='curl ${API}/nope'`]) {
    assert.deepEqual(statuses(PLANTS, code), ['ok', 'unverified'], code);
  }
  expect(PLAIN, `CMD="curl ${API}/nope"`, 'unverified', /kept in a variable or alias/);
  assert.deepEqual(statuses(`UA="curl 8.7" curl ${API}/plants`), ['ok']);
  expect(PLAIN, `curl.exe ${API}/plants`, 'ok');
  expect(PLAIN, `curl.exe ${API}/nope`, 'mismatch');
});

test('words that only mention curl are not requests', () => {
  for (const code of ['brew install curl', 'sudo apt-get install -y curl jq', 'which curl', 'command -v curl', 'curl --version', 'curl -V', 'curl --help all',
    `echo 'curl ${API}/nope'`, 'git commit -m "add curl example"', 'cd examples/curl', 'open https://docs.example/curl', `cat > run.sh <<'EOS'\ncurl ${API}/nope\nEOS`]) assert.deepEqual(statuses(code), [], code);
  // The same words around a real request do not hide it.
  assert.deepEqual(statuses(`which curl && curl ${API}/nope`), ['mismatch']);
});

test('smaller review defects', () => {
  // curl sends -X exactly as typed.
  expect(PLAIN, `curl -X POST ${API}/plants`, 'ok');
  expect(PLAIN, `curl -X post ${API}/plants`, 'mismatch', /"post" exactly as written/);
  expect(PLAIN, `curl -X delete ${API}/plants`, 'mismatch', /delete is not in the spec/);
  // A command with a broken quote never runs, and it takes the following lines with it.
  const broken = check(PLAIN, `curl -X POST ${API}/plants -d '{"n":"it's"}'`, `curl ${API}/nope`);
  assert.deepEqual(broken.map((f) => [f.status, f.line]), [['unverified', 2]]);
  assert.match(broken[0]!.messages.join(), /unclosed double quote/);
  // curl resolves ../ before sending, unless told not to.
  expect(PLAIN, `curl ${API}/plants/p1/../../health`, 'ok');
  expect(PLAIN, `curl ${API}/plants/./p1`, 'ok');
  expect(PLAIN, `curl --path-as-is ${API}/plants/p1/../../health`, 'mismatch');
  expect(PLAIN, `curl "${API}/plants/$ID/../../health"`, 'unverified', /\.\./);
  // The default port is the same server.
  expect(PLAIN, 'curl https://api.green.example:443/v2/plants', 'ok');
  expect(PLAIN, 'curl https://api.green.example:8443/v2/plants', 'unverified');
  // -G turns -d into a query, but does nothing for an upload or a form.
  assert.match(check(spec({ '/plants': GET }), `curl -d a=1 ${API}/plants`)[0]!.messages.join(), /add -G/);
  for (const flag of ['-T f', '-F a=b']) assert.doesNotMatch(check(spec({ '/plants': GET }), `curl ${flag} ${API}/plants`)[0]!.messages.join(), /add -G/);
});

test('a spec with nothing to compare against is bad input', () => {
  for (const paths of [undefined, null, [], 'x', {}]) assert.throws(() => readSpec(JSON.stringify({ openapi: '3.1.0', paths })), /no paths/, String(paths));
  assert.equal(readSpec('\uFEFF' + JSON.stringify({ openapi: '3.1.0', paths: { '/a': GET } })).length, 1);
});

test('a URL that is all variable is never matched to the root path', () => {
  const routes = spec({ '/': GET, '/plants': GET });
  expect(routes, `curl ${API}/`, 'ok');
  expect(routes, 'curl "$URL?x=1"', 'unverified');
  expect(routes, 'curl "$URL"', 'unverified');
});

test('a command that spans lines is still reported on one line', () => {
  const [found] = check(PLAIN, "Here's how", `curl ${API}/nope`, "that's it");
  assert.equal(found!.status, 'unverified');
  assert.doesNotMatch(found!.messages.join(), /\n/);
});

test('aliases and variables are never expanded: curl under another name is unverified', () => {
  // [what is written, the same shape without curl]
  const pairs: [string, string][] = [
    [`alias c=curl`, `alias ll='ls -l'`],
    [`alias c='curl -s'`, `alias c='grep -s'`],
    [`CURL=curl`, `NAME=curly`],
    [`CURL=/usr/bin/curl`, `PATH=/opt/curl/bin:$PATH`],
    [`export CMD="curl -s ${API}/nope"`, `export DOCS="see the curl docs"`],
    [`CMD='curl -s $URL'`, `UA='curl/8.7'`],
    [`$CURL ${API}/nope`, `$PAGER README.md`],
    ['"${CURL:-curl}" "' + API + '/nope"', '"${EDITOR:-vi}" notes.txt'],
    [`$(which curl) ${API}/nope`, `$(which python3) run.py`],
  ];
  for (const [curl, other] of pairs) {
    assert.deepEqual([...new Set(statuses(curl))], ['unverified'], curl);
    assert.deepEqual(statuses(other), [], other);
    // Next to a good example: neither hides it, and only the curl one stops a clean pass.
    assert.deepEqual([...new Set(statuses(PLANTS, curl))].sort(), ['ok', 'unverified'], curl);
    assert.deepEqual(statuses(PLANTS, other), ['ok'], other);
  }
  // Using the new name afterwards does not turn into a match or a mismatch.
  assert.ok(check(PLAIN, 'alias c=curl', `c ${API}/plants`).every((f) => f.status === 'unverified'));
  assert.ok(check(PLAIN, 'CURL=curl', `$CURL ${API}/plants`).every((f) => f.status === 'unverified'));
});

test('once curl itself is redefined, later curl lines in the block are unverified', () => {
  for (const define of [`alias curl='curl -X POST'`, `curl() { command curl -X POST "$@"; }`]) {
    assert.deepEqual(statuses(PLANTS, define, PLANTS), ['ok', 'unverified', 'unverified'], define);
  }
  assert.deepEqual(statuses(PLANTS, `alias curly='ls'`, PLANTS), ['ok', 'ok']); // control
});

test('nothing in the docs is executed or evaluated', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drift-'));
  try {
    const mark = join(dir, 'RAN');
    const lines = [`touch '${mark}'`, `X=$(touch '${mark}')`, `alias c="touch '${mark}'; curl ${API}/plants"`, `c`, `CMD="touch '${mark}'"; $CMD; eval "$CMD"`,
      `curl "${API}/plants?limit=$(touch '${mark}')"`, `curl "${API}/plants/\`touch '${mark}'\`"`, `diff <(touch '${mark}'; ${PLANTS}) x`, `bash -c "touch '${mark}'; ${PLANTS}"`];
    // Control: a shell given the same lines does create the file, so its absence below means something.
    spawnSync('sh', ['-c', lines[0]!]);
    assert.ok(existsSync(mark));
    rmSync(mark);
    writeFileSync(join(dir, 'doc.md'), ['```bash', ...lines, '```'].join('\n'));
    writeFileSync(join(dir, 'spec.json'), JSON.stringify({ openapi: '3.1.0', servers: ROOT, paths: { '/plants': GET } }));
    const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
    const { status, stdout } = spawnSync(process.execPath, [cli, '--spec', join(dir, 'spec.json'), join(dir, 'doc.md')], { encoding: 'utf8', cwd: dir });
    assert.match(stdout, /unverified/);
    assert.notEqual(status, 0);
    assert.equal(existsSync(mark), false, 'a command from the docs was run');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('C36: an unquoted <id> is a shell redirect, so it is never a match', () => {
  // [unquoted, the same request quoted]
  const pairs: [string, string][] = [
    [`curl ${API}/plants/<id>`, `curl "${API}/plants/<id>"`],
    [`curl ${API}/plants/<plant id> -H 'A: b'`, `curl '${API}/plants/<plant id>' -H 'A: b'`],
    [`curl -u <user> ${API}/plants`, `curl -u '<user>' ${API}/plants`],
    [`curl -X POST -d <body> ${API}/plants`, `curl -X POST -d '<body>' ${API}/plants`],
  ];
  for (const [bare, quoted] of pairs) {
    expect(PLAIN, quoted, 'ok');
    expect(PLAIN, bare, 'unverified', /unquoted <…>.*redirect/);
  }
  // Other placeholder styles need no quotes, and a real redirect is not a placeholder.
  for (const code of [`curl ${API}/plants/:id`, `curl ${API}/plants/{id}`, `curl ${API}/plants/$ID`, `curl -d @- ${API}/plants < body.json > out.json`]) expect(PLAIN, code, 'ok');
  // It does not soften a disagreement the tool is sure of.
  expect(PLAIN, `curl ${API}/nope/<id>`, 'mismatch');
});

// Known limits, not passes: the tool could say more here, and holds back. A change in either direction should be noticed.
test('limits that stay unverified', () => {
  // One line for the whole command, even though the second request is wrong.
  expect(PLAIN, `${PLANTS} --next ${API}/nope`, 'unverified', /none of its requests were checked/);
  // The spec puts /legacy elsewhere. The root host may still answer (a proxy, an old alias), so this is not called wrong.
  expect(spec({ '/legacy': { servers: [{ url: 'https://old.green.example' }], ...GET }, '/plants': GET }), `curl ${API}/legacy`, 'unverified', /own servers/);
  expect(PLAIN, `curl ${API}/plants//photos`, 'unverified', /empty segment/);
});

// Close variants found by an independent review of the first fixes. Each list pairs a repro with its controls.
const HOST = 'https://api.example.test';
const on = (url: string, ...paths: string[]) => spec(Object.fromEntries(paths.map((p) => [p, GET])), { servers: [{ url }] });
type Row = [code: string, status: Finding['status'], reason?: RegExp];
const each = (routes: ReturnType<typeof readSpec>, rows: Row[]) => { for (const [code, status, reason] of rows) expect(routes, code, status, reason); };

test('variant 1: a variable that may hold the path is not matched to the root path', () => {
  each(on(HOST, '/', '/plants'), [
    [`curl "${HOST}$ENDPOINT"`, 'unverified', /path comes from a variable/], ['curl "https://$HOST"', 'unverified', /path comes from a variable/],
    [`curl "${HOST}$ENDPOINT?limit=1"`, 'unverified'], [`curl "${HOST}$PREFIX/plants"`, 'unverified'],
    [`curl ${HOST}`, 'ok'], [`curl ${HOST}/`, 'ok'], ['curl "https://$HOST/"', 'ok'], ['curl "https://$HOST/plants"', 'ok'], ['curl "https://api.$DOMAIN/plants"', 'ok'], ['curl "http://localhost:$PORT/plants"', 'ok'],
  ]);
});

test('variant 2: an unquoted <10> or <$N> is a redirect too', () => {
  const routes = spec({ '/plants': { get: { parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }], responses: {} } }, '/plants/{id}': GET }, { servers: [{ url: HOST }] });
  for (const value of ['<10>', '<$N>', '<${N}>', '<n>']) {
    each(routes, [[`curl ${HOST}/plants?limit=${value}`, 'unverified', /redirect/], [`curl ${HOST}/plants?limit=${value} -H 'X-A: b'`, 'unverified', /redirect/], [`curl "${HOST}/plants?limit=${value}"`, 'ok']]);
  }
  each(routes, [[`curl ${HOST}/plants/<123>`, 'unverified', /redirect/], [`curl ${HOST}/plants?limit=10`, 'ok'], [`curl ${HOST}/plants?limit=$N`, 'ok'], [`curl ${HOST}/plants?limit=10 < in.txt > out.txt`, 'ok'], [`curl ${HOST}/plants?limt=<10>`, 'mismatch']]);
});

test('variant 3: curl.exe by its Windows path is still curl', () => {
  const routes = on(HOST, '/plants'), exe = '"C:\\Windows\\System32\\curl.exe"';
  each(routes, [[`${exe} ${HOST}/plants`, 'ok'], [`${exe} ${HOST}/plantz`, 'mismatch'], [`'C:\\Windows\\System32\\curl.exe' ${HOST}/plantz`, 'mismatch'], [`"/c/Windows/System32/curl.exe" ${HOST}/plantz`, 'mismatch']]);
  // Without quotes a Unix shell drops the backslashes, so what runs is not known.
  expect(routes, `C:\\Windows\\System32\\curl.exe ${HOST}/plantz`, 'unverified');
  assert.deepEqual(check(routes, `curl ${HOST}/plants`, `${exe} ${HOST}/plantz`).map((f) => f.status), ['ok', 'mismatch']);
  assert.deepEqual(check(routes, `"C:\\Windows\\System32\\where.exe" ${HOST}/plantz`), []); // control
});

test('variant 4: a path is only wrong if no value of its variables could make it right', () => {
  each(on(`${HOST}/v1`, '/', '/plants', '/plants/{id}/photos'), [
    [`curl "${HOST}/$VERSION/plants"`, 'unverified', /some value.*\/v1\/plants/], [`curl "${HOST}/v1$ENDPOINT"`, 'unverified', /some value/], [`curl "${HOST}/$PATH_AND_MORE"`, 'unverified'],
    [`curl "${HOST}/{version}/plants"`, 'unverified'], [`curl "${HOST}/v1/$REST"`, 'unverified'],
    [`curl "${HOST}/v1/plants"`, 'ok'], [`curl "${HOST}/v1/plants/$ID/photos"`, 'ok'],
    // Still certain, whatever the variable holds.
    [`curl "${HOST}/v2/plants"`, 'mismatch'], [`curl "${HOST}/$VERSION/plantz"`, 'mismatch'], [`curl "${HOST}/v2/$REST"`, 'mismatch'], [`curl "${HOST}/v10$REST"`, 'mismatch'],
    [`curl "${HOST}/v1/plants/$ID/nope"`, 'mismatch'], [`curl "${HOST}/v1/nope/$ID"`, 'mismatch'],
  ]);
  const listed = spec({ '/plants': GET }, { servers: [{ url: `${HOST}/{v}`, variables: { v: { default: 'v1', enum: ['v1', 'v2'] } } }] });
  each(listed, [[`curl "${HOST}/v9/$REST"`, 'mismatch'], [`curl "${HOST}/v1$REST"`, 'unverified'], [`curl "${HOST}/v2/plants"`, 'ok']]);
});
