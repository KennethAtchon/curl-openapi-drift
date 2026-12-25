// Turns the words of one curl command into the requests it would make. Never runs it.
import { CALLS_CURL, HOLE, readShell, SHELL_PROGRAM } from './shell.ts';

export interface Request {
  method: string;
  url: string;
  /** Query pairs added by -G or --url-query, already split; name null = unreadable. */
  extraQuery: (string | null)[];
  sendsBody: boolean;
  /** Set when the method comes from -d and friends, not from the author. */
  impliedBy?: string;
  /** --path-as-is: curl sends ../ instead of resolving it. */
  pathAsIs?: boolean;
}
export type Example = { line: number; command: string; cutUrl?: boolean; placeholder?: boolean } & ({ requests: Request[] } | { unreadable: string });

const TAKES_VALUE = new Set(`-A --user-agent -b --cookie -c --cookie-jar -C --continue-at -D --dump-header -e --referer -E --cert
--cacert --capath --cert-type --ciphers --connect-timeout --connect-to -H --header --interface --key --key-type --limit-rate
-m --max-time --max-redirs --max-filesize -o --output --output-dir --oauth2-bearer --aws-sigv4 --pass -r --range --resolve --retry
--retry-delay --retry-max-time --tls-max --trace --trace-ascii -u --user --unix-socket -w --write-out -x --proxy -U --proxy-user
--proxy-header --stderr -y --speed-time -Y --speed-limit -z --time-cond -P --ftp-port --expect100-timeout --happy-eyeballs-timeout-ms`.split(/\s+/));
const NO_VALUE = new Set(`-# --progress-bar -0 --http1.0 --http1.1 --http2 --http2-prior-knowledge --http3 -1 --tlsv1 --tlsv1.2 --tlsv1.3
-4 --ipv4 -6 --ipv6 -a --append --anyauth --basic --digest --negotiate --ntlm --compressed --create-dirs -f --fail --fail-with-body
--fail-early -g --globoff -i --include -j --junk-session-cookies -J --remote-header-name -k --insecure -L --location --location-trusted
-n --netrc -N --no-buffer --no-keepalive --no-progress-meter -O --remote-name --post301 --post302 --post303
-q --disable --raw --retry-all-errors --retry-connrefused -s --silent -S --show-error --ssl-reqd --tcp-nodelay --tr-encoding -v --verbose
-Z --parallel`.split(/\s+/));
const PRINTS_ONLY = new Set(['-V', '--version', '-h', '--help', '-M', '--manual']);
const DATA = new Set(['-d', '--data', '--data-ascii', '--data-raw', '--data-binary', '--data-urlencode', '--json']);
const FORM = new Set(['-F', '--form', '--form-string']);

/** Names in "a=1&b=2". A name that depends on a run-time value is null. */
export function queryNames(text: string): (string | null)[] {
  return text.split('&').filter(Boolean).map((pair) => {
    const eq = pair.indexOf('=');
    const name = eq < 0 ? pair : pair.slice(0, eq);
    if (!name || name.includes(HOLE)) return null;
    try { return decodeURIComponent(name.replace(/\+/g, ' ')); } catch { return null; }
  });
}

function urlencodeName(value: string): (string | null)[] {
  // --data-urlencode forms: "name=content", "=content", "content", "@file", "name@file"
  const at = value.search(/[=@]/);
  if (at <= 0) return [null];
  return queryNames(value.slice(0, at) + '=');
}

export function parseCurl(args: string[]): { requests: Request[] } | { unreadable: string } {
  let explicit: string | undefined, get = false, head = false, upload = false, literalUrls = false, pathAsIs = false;
  let body: string | undefined;
  const urls: string[] = [], dataNames: (string | null)[] = [], urlQuery: (string | null)[] = [];

  const queue = [...args];
  while (queue.length) {
    const word = queue.shift()!;
    if (word === HOLE) return { unreadable: 'a variable stands where an option or URL should be' };
    if (!word.startsWith('-') || word === '-') { urls.push(word); continue; }
    let flag = word, attached: string | undefined;
    if (!word.startsWith('--') && word.length > 2) {
      flag = word.slice(0, 2);
      const rest = word.slice(2);
      if (NO_VALUE.has(flag) || flag === '-G' || flag === '-I') queue.unshift(`-${rest}`);
      else attached = rest;
    }
    const value = (): string | undefined => attached ?? queue.shift();
    if (PRINTS_ONLY.has(flag)) return { requests: [] }; // curl prints and exits
    if (flag === '-X' || flag === '--request') {
      explicit = value();
      if (!explicit) return { unreadable: `${flag} has no value` };
      if (explicit.includes(HOLE)) return { unreadable: 'the method comes from a variable' };
    } else if (flag === '--url') { const url = value(); if (url) urls.push(url); }
    else if (flag === '-G' || flag === '--get') get = true;
    else if (flag === '-I' || flag === '--head') head = true;
    else if (flag === '-g' || flag === '--globoff') literalUrls = true;
    else if (flag === '--path-as-is') pathAsIs = true;
    else if (flag === '-T' || flag === '--upload-file') { value(); upload = true; body ??= flag; }
    else if (DATA.has(flag)) {
      const text = value() ?? '';
      body ??= flag;
      if (flag === '--data-urlencode') dataNames.push(...urlencodeName(text));
      else if (text.startsWith('@') && flag !== '--data-raw') dataNames.push(null);
      else dataNames.push(...queryNames(text));
    } else if (FORM.has(flag)) { value(); body ??= flag; }
    else if (flag === '--url-query') {
      const text = value() ?? '';
      urlQuery.push(...(text.startsWith('+') ? queryNames(text.slice(1)) : urlencodeName(text)));
    } else if (flag === '--next' || flag === '-:') return { unreadable: '--next (several requests in one command) is not supported, so none of its requests were checked' };
    else if (flag === '-K' || flag === '--config') return { unreadable: '--config reads options from a file' };
    else if (TAKES_VALUE.has(flag)) value();
    else if (!NO_VALUE.has(flag)) return { unreadable: `option ${flag} is not known to this tool` };
  }
  if (!urls.length) return { unreadable: 'no URL found' };
  for (const url of urls) {
    if (!literalUrls && (/\{[^}]*,[^}]*\}/.test(url) || /\[[^\]]*-[^\]]*\]/.test(url))) return { unreadable: 'the URL uses curl globbing ({a,b} or [1-9])' };
  }
  const implied = head ? 'HEAD' : upload ? 'PUT' : body && !get ? 'POST' : 'GET';
  return {
    requests: urls.map((url) => ({
      method: explicit ?? implied, url,
      extraQuery: [...urlQuery, ...(get ? dataNames : [])],
      sendsBody: !!body && !get,
      ...(explicit || head || get || !body ? {} : { impliedBy: body }),
      ...(pathAsIs ? { pathAsIs } : {}),
    })),
  };
}

const CURL = /^(?:.*[/\\])?curl(?:\.exe)?$/;
/** Programs that install, find or describe curl and cannot make a request with it. */
const ABOUT_CURL = new Set('brew port apt apt-get apk yum dnf pacman choco winget scoop snap which whereis type man hash'.split(' '));

/** Whether a command we do not follow still seems to run curl. Better one report too many than a silent gap. */
function runsCurl(words: string[], next?: string): boolean {
  if (ABOUT_CURL.has(words[0] ?? '')) return false;
  // echo 'curl …' only prints, unless the text goes on to a shell.
  const printed = /^(echo|printf)$/.test(words[0] ?? '') && !SHELL_PROGRAM.test(next ?? '');
  return words.some((word, i) => {
    if (/^curl$|^\S*curl\.exe$/.test(word) && !word.includes('://')) return true;
    if (/\s/.test(word)) return !printed && CALLS_CURL.test(word);
    return CURL.test(word) && !word.includes('://') && (word.startsWith('/') || i < words.length - 1);
  });
}

const DEFINES = new Set(['alias', 'export', 'declare', 'typeset', 'local', 'readonly']);
/** NAME=value that puts curl, or a whole curl command, under another name. The value is read as text, never expanded. */
function renamesCurl(word: string): boolean {
  const value = /^[A-Za-z_][\w-]*=([\s\S]*)$/.exec(word)?.[1];
  return value !== undefined && (CURL.test(value.trim()) || /^\s*curl(\.exe)?\s+-/.test(value) || CALLS_CURL.test(value));
}

export function curlExamples(code: string, firstLine: number): Example[] {
  // "$ curl …" transcripts: drop the prompt so the command is still read.
  const { commands, problems } = readShell(code.replace(/^(\s*)[$%] (?=\S)/gm, '$1'), firstLine);
  const examples: Example[] = [];
  let redefined = false; // from here on, "curl" may mean something else
  for (const [n, { words, line, cutUrl, placeholder, broken }] of commands.entries()) {
    let at = 0;
    while (at < words.length && (/^[A-Za-z_]\w*=/.test(words[at]!) || ['sudo', 'time', 'command'].includes(words[at]!))) at++;
    const command = words.join(' ').replaceAll(HOLE, '…');
    if (broken) { if (/\bcurl\b/.test(command)) examples.push({ line, command, unreadable: broken }); continue; }
    if (words[at - 1] === 'command' && /^-[vV]$/.test(words[at] ?? '')) continue; // only looks curl up
    if (at === words.length || DEFINES.has(words[at]!)) {
      if (words.some(renamesCurl)) examples.push({ line, command, unreadable: 'curl is kept in a variable or alias here, and this tool does not follow those' });
      if (words[at] === 'alias' && words.some((w) => w.startsWith('curl='))) redefined = true;
      continue;
    }
    if (words[at]!.startsWith('curl()')) redefined = true;
    if (redefined && CURL.test(words[at]!)) { examples.push({ line, command, unreadable: 'an alias or function in this block changes what curl does' }); continue; }
    // $CURL https://…: the name is unknown, and a URL after it means it may well be curl.
    if (words[at]!.includes(HOLE) && words.slice(at + 1).some((w) => /^(https?:\/\/|\uFFFC.*\/)/.test(w))) { examples.push({ line, command, unreadable: 'the program is named by a variable, so it may be curl' }); continue; }
    if (CURL.test(words[at] ?? '')) examples.push({ line, command, ...(cutUrl ? { cutUrl } : {}), ...(placeholder ? { placeholder } : {}), ...parseCurl(words.slice(at + 1)) });
    else if (runsCurl(words.slice(at), commands[n + 1]?.words[0])) examples.push({ line, command, unreadable: `curl is run through "${words[at]!.replace(/\s+/g, ' ').slice(0, 40).replaceAll(HOLE, '…')}", which this tool does not read` });
  }
  for (const { line, reason } of problems) {
    if (/\bcurl\b/.test(code)) examples.push({ line, command: '(shell block)', unreadable: reason });
  }
  return examples.sort((a, b) => a.line - b.line);
}
