// Compares documented curl requests with the spec. Three outcomes, and "unverified" is never a pass.
import { shellBlocks } from './markdown.ts';
import { curlExamples, queryNames, type Request } from './curl.ts';
import type { Operation, Route, Server } from './openapi.ts';
import { HOLE } from './shell.ts';

export type Status = 'ok' | 'mismatch' | 'unverified';
export interface Finding { status: Status; line: number; command: string; request?: string; matched?: string; messages: string[] }

type Verdict = { status: Status; matched?: string; messages: string[] };
const show = (text: string) => text.replaceAll(HOLE, '…');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function splitUrl(raw: string): { origin: string | null; path: string; query: string } {
  const noHash = raw.split('#')[0]!;
  const q = noHash.indexOf('?');
  const query = q < 0 ? '' : noHash.slice(q + 1);
  let rest = q < 0 ? noHash : noHash.slice(0, q);
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(rest);
  // $BASE_URL/things: everything before the first slash is unknown.
  if (!scheme && rest.startsWith(HOLE)) return { origin: null, path: rest.slice(1).replace(/^[^/]*/, ''), query };
  if (scheme) rest = rest.slice(scheme[0].length);
  const slash = rest.indexOf('/');
  const host = slash < 0 ? rest : rest.slice(0, slash);
  // https://$HOST and https://host$ENDPOINT: the variable may hold some or all of the path. After a dot or colon it is part of the host.
  if (slash < 0 ? host.includes(HOLE) : /[^.:]\uFFFC$/.test(host)) return { origin: null, path: '', query };
  return { origin: host.includes(HOLE) ? null : `${(scheme?.[1] ?? 'http').toLowerCase()}://${host.toLowerCase()}`, path: slash < 0 ? '/' : rest.slice(slash), query };
}

const PLACEHOLDER = /^(\{[^{}]+\}|<[^<>]+>|:[A-Za-z_]\w*)$/;
/** Resolves ./ and ../ the way curl does before it sends a path. Undefined if ../ would remove an unknown part. */
function resolveDots(path: string): string | undefined {
  if (!/\/\.\.?(\/|$)/.test(path)) return path;
  const out: string[] = [], parts = path.split('/').slice(1);
  for (const [i, part] of parts.entries()) {
    if (part !== '.' && part !== '..') { out.push(part); continue; }
    if (part === '..' && out.pop()?.includes(HOLE)) return undefined;
    if (i === parts.length - 1) out.push('');
  }
  return `/${out.join('/')}`;
}

/** https://host:443 and https://host are one server. */
const dropDefaultPort = (origin: string) => origin.replace(/^(https:\/\/.*):443$/i, '$1').replace(/^(http:\/\/.*):80$/i, '$1');

/** doubt: the URL could be on this server, but part of it cannot be compared with the spec. */
type OnServer = { path: string; hostKnown: boolean; doubt?: string };
/** at: how far the URL got before it stopped agreeing with the server. */
type OffServer = { at: 'host' | 'base'; why?: string };

/** Compares text with a server URL part such as https://{region}.api.example or /{version}. */
function onTemplate(part: string, server: Server, text: string, end: string): { length: number; bad?: string; doubt?: string } | undefined {
  const names: string[] = [];
  const pattern = (value: (name: string) => string) => new RegExp(`^${part.split(/(\{[^}]*\})/).map((p) => (/^\{[^}]*\}$/.test(p) ? value(p.slice(1, -1)) : escape(p))).join('')}${end}`);
  const isHost = end === '$'; // hosts are compared in lower case
  const values = (name: string) => server.allowed[name]?.map((v) => (isHost ? v.toLowerCase() : v));
  const exact = pattern((name) => { const allowed = values(name); return allowed ? `(?:${allowed.map(escape).join('|')})` : '[^/]+'; }).exec(text);
  if (exact) return { length: exact[0].length };
  const loose = pattern((name) => { names.push(name); return '([^/]+)'; }).exec(text);
  if (!loose) return undefined;
  for (const [i, name] of names.entries()) {
    const value = loose[i + 1]!, allowed = values(name);
    if (!allowed || allowed.includes(value)) continue;
    const list = allowed.join(', ');
    if (value.includes(HOLE) || PLACEHOLDER.test(value)) return { length: loose[0].length, doubt: `the server variable "${name}" is not filled in; the spec allows only ${list}` };
    return { length: loose[0].length, bad: `"${value}" is not an allowed value for the server variable "${name}" (it has: ${list})` };
  }
  return { length: loose[0].length };
}

function onServer(server: Server, origin: string | null, path: string): OnServer | OffServer {
  const m = /^((?:[a-z][a-z0-9+.-]*|\{[^}]*\}):\/\/[^/]*)?(.*)$/i.exec(server.url)!;
  const host = m[1], base = (m[2] ?? '').replace(/\/+$/, '');
  const hostKnown = !!host && !!origin;
  let doubt: string | undefined;
  if (host && origin) {
    // Only the fixed text is lower-cased, so {Region} still finds its variable.
    const wanted = host.replace(/[^{}]+(?![^{}]*\})/g, (text) => text.toLowerCase());
    const hit = onTemplate(wanted, server, origin, '$') ?? onTemplate(dropDefaultPort(wanted), server, dropDefaultPort(origin), '$');
    if (!hit) return { at: 'host' };
    if (hit.bad) return { at: 'host', why: hit.bad };
    doubt = hit.doubt;
  }
  if (!base) return { path, hostKnown, ...(doubt ? { doubt } : {}) };
  const hit = onTemplate(base, server, path, '(?=/|$)');
  if (hit && !hit.bad) { doubt ??= hit.doubt; return { path: path.slice(hit.length) || '/', hostKnown, ...(doubt ? { doubt } : {}) }; }
  // $BASE_URL may already contain the base path.
  return origin === null ? { path, hostKnown } : { at: 'base', ...(hit?.bad ? { why: hit.bad } : {}) };
}

/** Every base path a server allows. Variables with no list of values stay as {name}. */
function basePaths(server: Server): string[] {
  const base = server.url.replace(/^[^/]*:\/\/[^/]*/, '').replace(/\/+$/, '');
  return Object.entries(server.allowed).reduce((all, [name, values]) => all.flatMap((b) => (b.includes(`{${name}}`) ? values.map((v) => b.replaceAll(`{${name}}`, v)) : [b])), [base]);
}

/** Whether some value for the unknown parts turns path into template. Unknown text may be empty or hold slashes; a {name} may not. */
function couldBe(template: string, path: string): boolean {
  const want = template.split(/(\{[^}]*\})/).flatMap((p) => (/^\{[^}]*\}$/.test(p) ? [null] : [...p])); // null = {name}
  const have = path.split('/').map((s) => (PLACEHOLDER.test(s) ? HOLE : s)).join('/');
  const seen = new Set<string>();
  const go = (h: number, w: number, used: boolean): boolean => {
    const key = `${h},${w},${used}`;
    if (seen.has(key)) return false;
    seen.add(key);
    if (h === have.length && w === want.length) return true;
    const c = have[h], t = want[w];
    if (t === null && used && go(h, w + 1, false)) return true;
    if (c === HOLE) return go(h + 1, w, used) || (w < want.length && go(h, w + 1, false)) || (t === null && go(h + 1, w, true));
    if (c === undefined || t === undefined) return false;
    return t === null ? c !== '/' && go(h + 1, w, true) : c === t && go(h + 1, w + 1, false);
  };
  return go(0, 0, false);
}

type Fit = 'no' | 'possible' | 'yes';

function fits(template: string, path: string): Fit {
  const want = template.split('/'), got = path.split('/');
  if (want.length !== got.length) return 'no';
  let fit: Fit = 'yes';
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!, g = got[i]!;
    const unknown = g.includes(HOLE) || PLACEHOLDER.test(g);
    if (!w.includes('{')) {
      if (w === g) continue;
      let plain = g; try { plain = decodeURIComponent(g); } catch { /* compare as written */ }
      if (plain === w) continue;
      if (!unknown) return 'no';
      const could = new RegExp(`^${g.split(HOLE).map(escape).join('.*')}$`).test(w) || PLACEHOLDER.test(g);
      if (!could) return 'no';
      fit = 'possible';
    } else {
      if (!g) return 'no';
      if (/^\{[^{}]+\}$/.test(w)) continue;
      const pattern = new RegExp(`^${w.split(/\{[^}]*\}/).map(escape).join('.+')}$`);
      if (pattern.test(g)) continue;
      if (!unknown) return 'no';
      fit = 'possible';
    }
  }
  return fit;
}

function closest(name: string, options: string[]): string | undefined {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length]!;
  };
  const norm = (s: string) => s.toLowerCase().replace(/[_-]/g, '');
  return options.map((o) => ({ o, d: distance(norm(name), norm(o)) })).filter(({ o, d }) => d <= Math.min(2, Math.floor(o.length / 3))).sort((a, b) => a.d - b.d)[0]?.o;
}

function checkQuery(op: Operation, names: (string | null)[]): { mismatches: string[]; unknowns: string[] } {
  const mismatches: string[] = [], unknowns: string[] = [];
  const known = op.query.map((p) => p.name);
  const given = names.filter((n): n is string => n !== null);
  const hidden = given.length < names.length;
  if (hidden) unknowns.push('part of the query comes from a variable or file');
  for (const name of new Set(given)) {
    if (op.query.some((p) => p.name === name || (p.deepObject && name.startsWith(`${p.name}[`)))) continue;
    if (op.gaps.length) { unknowns.push(`query parameter "${name}" could not be checked (${op.gaps.map((g) => g.reason).join('; ')})`); continue; }
    const near = closest(name, known.filter((k) => !given.includes(k)));
    mismatches.push(`query parameter "${name}" is not in the spec${near ? `; did you mean "${near}"?` : known.length ? ` (it has: ${known.join(', ')})` : ' (it has none)'}`);
  }
  for (const p of op.query) {
    if (!p.required || given.some((n) => n === p.name || (p.deepObject && n.startsWith(`${p.name}[`)))) continue;
    if (hidden) unknowns.push(`required query parameter "${p.name}" may be in the part that cannot be read`);
    else mismatches.push(`required query parameter "${p.name}" is missing`);
  }
  // Silence about a gap would read as a pass: the example may lack something the spec requires.
  if (!unknowns.length) for (const gap of op.gaps) if (gap.needed) unknowns.push(`a required query parameter may be missing (${gap.reason})`);
  return { mismatches, unknowns };
}

export function checkRequest(routes: Route[], request: Request): Verdict {
  const { origin, path: written, query } = splitUrl(request.url);
  const path = request.pathAsIs ? written : resolveDots(written);
  if (path === undefined) return { status: 'unverified', messages: ['../ in the path removes a part that comes from a variable'] };
  const names = [...queryNames(query), ...request.extraQuery];
  if (!path) return { status: 'unverified', messages: ['the path comes from a variable, so it cannot be compared with the spec'] };
  if (path.includes('//')) return { status: 'unverified', messages: ['the path has an empty segment (//)'] };

  const method = request.method.toUpperCase();
  const off: OffServer[] = [], reachable = new Set<string>();
  const unknown = path.split('/').some((s) => s.includes(HOLE) || PLACEHOLDER.test(s));
  const place = (route: Route, servers: Server[]) => servers.flatMap((server) => {
    const on = onServer(server, origin, path);
    if (unknown && !('at' in on && on.at === 'host')) for (const base of basePaths(server)) if (couldBe(base + route.template, path)) reachable.add(base + route.template);
    if ('at' in on) { off.push(on); return []; }
    return [{ route, ...on, fit: fits(route.template, on.path) }];
  });
  // An operation can have servers of its own, and then the ones above it no longer apply.
  const serversFor = (route: Route) => route.operations.get(method)?.servers ?? [...new Set([...route.servers, ...[...route.operations.values()].flatMap((op) => op.servers)])];
  const inScope = routes.flatMap((route) => place(route, serversFor(route)));
  const offHere = [...off];
  const fixed = (t: string) => t.split('/').filter((s) => s && !s.includes('{')).length;
  const elsewhere = routes.flatMap((route) => { const here = serversFor(route); return place(route, route.known.filter((s) => !here.includes(s))); }).filter((c) => c.fit === 'yes');
  const ownServers = (): Verdict => {
    const { route } = elsewhere.reduce((a, b) => (fixed(b.route.template) > fixed(a.route.template) ? b : a));
    return { status: 'unverified', messages: [`${request.method} ${route.template} has its own servers in the spec (${serversFor(route).map((s) => s.url).join(', ')}), and this URL is not on them`] };
  };

  const undecided = (): Verdict => ({ status: 'unverified', messages: [`the path has a variable in it, and some value would match the spec: ${[...reachable].slice(0, 3).join(' or ')}`] });

  if (!inScope.length) {
    if (elsewhere.length) return ownServers();
    if (reachable.size) return undecided();
    const base = offHere.filter((o) => o.at === 'base');
    if (base.length) return { status: 'mismatch', messages: [`the path ${show(path)} is outside every server base path in the spec`, ...new Set(base.flatMap((o) => o.why ?? []))] };
    return { status: 'unverified', messages: [`the host ${origin ? show(origin) : 'is unknown and'} is not a server in the spec`, ...new Set(offHere.flatMap((o) => o.why ?? []))] };
  }

  const sure = inScope.filter((c) => c.fit === 'yes');
  if (!sure.length) {
    const maybe = inScope.filter((c) => c.fit === 'possible');
    if (elsewhere.length) return ownServers();
    if (maybe.length) return { status: 'unverified', messages: [`a variable stands where the spec has fixed text; it could be ${[...new Set(maybe.map((c) => c.route.template))].join(' or ')}`] };
    if (origin === null) return { status: 'unverified', messages: [`the host is a variable and ${show(path)} matches no path in the spec, so it may be another API`] };
    if (reachable.size) return undecided();
    const paths = [...new Set(routes.map((r) => r.template))];
    const asked = show(inScope[0]!.path);
    const near = paths.find((t) => closest(asked, [t]) === t) ?? paths.find((t) => { const a = t.split('/'), b = asked.split('/'); return a.length === b.length && a.filter((s, i) => s !== b[i] && !s.includes('{')).length === 1; });
    return { status: 'mismatch', messages: [`the path ${asked} is not in the spec${near ? `; the closest is ${near}` : ''}`] };
  }

  // OpenAPI: a fixed path wins over a templated one. Equal claims stay ambiguous.
  const best = Math.max(...sure.map((c) => fixed(c.route.template)));
  if (elsewhere.some((c) => fixed(c.route.template) > best)) return ownServers();
  // Several servers can accept one URL. Keep the reading that leaves the least open.
  const open = (c: OnServer) => (c.doubt ? 2 : 0) + (c.hostKnown ? 0 : 1);
  const top = [...new Map(sure.filter((c) => fixed(c.route.template) === best).sort((a, b) => open(b) - open(a)).map((c) => [c.route.template, c])).values()];

  const verdicts = top.map(({ route, hostKnown, doubt }): Verdict => {
    const matched = `${request.method} ${route.template}`;
    if (route.unresolved) return { status: 'unverified', matched, messages: [`the spec entry could not be read (${route.unresolved})`] };
    const op = route.operations.get(method);
    if (op && request.method !== method) return { status: 'mismatch', matched: route.template, messages: [`curl sends "${request.method}" exactly as written, and method names are case-sensitive; write -X ${method}`] };
    if (!op) {
      const has = [...route.operations.keys()];
      if ((request.method === 'HEAD' && has.includes('GET')) || request.method === 'OPTIONS') return { status: 'unverified', matched, messages: [`the spec does not list ${request.method} for ${route.template}, but many servers answer it`] };
      const why = request.impliedBy ? `. ${request.impliedBy} makes curl send ${request.method}${has.includes('GET') && /^(-d|--data.*)$/.test(request.impliedBy) ? '; add -G to send it as a query' : ''}` : '';
      return { status: 'mismatch', matched: route.template, messages: [`${request.method} is not in the spec for ${route.template} (it has: ${has.join(', ') || 'no methods'})${why}`] };
    }
    const { mismatches, unknowns } = checkQuery(op, names);
    if (doubt) unknowns.unshift(doubt);
    const notes = hostKnown ? [] : ['note: the host was not checked'];
    if (request.sendsBody) notes.push('note: the request body was not checked');
    return { status: mismatches.length ? 'mismatch' : unknowns.length ? 'unverified' : 'ok', matched, messages: [...mismatches, ...unknowns, ...notes] };
  });
  if (verdicts.length === 1) return verdicts[0]!;
  if (verdicts.every((v) => v.status === 'mismatch')) return verdicts[0]!;
  return { status: 'unverified', messages: [`more than one path fits equally well: ${top.map((c) => c.route.template).join(' and ')}`] };
}

export function checkMarkdown(markdown: string, routes: Route[]): Finding[] {
  return shellBlocks(markdown).flatMap((block) => curlExamples(block.code, block.line)).flatMap((example): Finding[] => {
    const { line, command } = example;
    if ('unreadable' in example) return [{ status: 'unverified', line, command, messages: [example.unreadable] }];
    return example.requests.map((request) => {
      const verdict = checkRequest(routes, request);
      if (example.placeholder && verdict.status !== 'mismatch') {
        verdict.status = 'unverified';
        verdict.messages.unshift('an unquoted <…> is a redirect to the shell, so this does not run as written; put it in quotes');
      }
      if (example.cutUrl) {
        verdict.status = 'mismatch';
        verdict.messages.unshift('an unquoted & ends this command, so the rest of the URL is never sent; put the URL in quotes');
      }
      return { line, command, request: `${request.method} ${show(request.url)}`, ...verdict };
    });
  });
}
