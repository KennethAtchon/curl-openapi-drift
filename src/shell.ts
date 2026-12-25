// A deliberately small shell reader: enough to split documented commands into words.
// Anything decided at run time ($VAR, $(cmd), <placeholder>) becomes HOLE, never a guess.
export const HOLE = '\uFFFC';
export interface Command {
  words: string[];
  line: number;
  /** An unquoted & cut a URL short. */
  cutUrl?: boolean;
  /** An unquoted <name> was read as something the reader fills in. */
  placeholder?: boolean;
  /** Why the shell would refuse this command. */
  broken?: string;
}
export interface ShellRead { commands: Command[]; problems: { line: number; reason: string }[] }

/** Text that calls curl with an option or a URL, as opposed to prose that names it. */
export const CALLS_CURL = /(?:^|[\s;|&(`'"/\\=])curl(?:\.exe)?\s+(?:-|["']?(?:https?:\/\/|\$|\uFFFC|localhost\b|[\w-]+(?:\.[\w-]+)+[/:]))/;
export const SHELL_PROGRAM = /^(?:.*\/)?(?:(?:ba|z|da|k)?sh|ssh)$/;

/** Index just past the bracket that closes the one at start. Quoted brackets do not count. */
function closeBracket(code: string, start: number): number {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (c === '\\') i++;
    else if (c === "'") { const end = code.indexOf("'", i + 1); if (end < 0) return code.length; i = end; }
    else if (c === '"') { for (i++; i < code.length && code[i] !== '"'; i++) if (code[i] === '\\') i++; }
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i + 1;
  }
  return code.length;
}

export function readShell(code: string, firstLine = 1): ShellRead {
  const commands: Command[] = [];
  const problems: ShellRead['problems'] = [];
  let words: string[] = [], word: string | null = null, line = firstLine, startLine = firstLine;
  let cutUrl = false, placeholder = false, broken: string | undefined;
  let skipNext = false; // the next word is a redirect target
  let heredocs: string[] = [];
  let i = 0;

  const add = (text: string) => { if (word === null) { word = ''; if (!words.length) startLine = line; } word += text; };
  const endWord = () => { if (word !== null) { if (skipNext) skipNext = false; else words.push(word); word = null; } };
  const endCommand = () => { endWord(); skipNext = false; if (words.length) commands.push({ words, line: startLine, ...(cutUrl ? { cutUrl } : {}), ...(placeholder ? { placeholder } : {}), ...(broken ? { broken } : {}) }); words = []; cutUrl = placeholder = false; broken = undefined; };

  // Steps over text decided at run time, leaving a hole in the current word.
  const hole = (length: number, kind?: string) => {
    const text = code.slice(i, i + length);
    if (kind && /\bcurl\b/.test(text)) problems.push({ line, reason: `curl inside ${kind} is not read` });
    add(HOLE);
    line += text.split('\n').length - 1;
    i += length;
  };
  // Reads $VAR, ${VAR}, $(cmd) or `cmd` at i. Returns false if it is a plain dollar sign.
  const expansion = (): boolean => {
    const rest = code.slice(i);
    const simple = /^\$(?:[A-Za-z_]\w*|[0-9@*#?$!-]|\{[^}]*\})/.exec(rest);
    if (simple) hole(simple[0].length);
    else if (rest.startsWith('$(')) hole(closeBracket(code, i + 1) - i, 'a command substitution');
    else if (rest[0] === '`') { const end = rest.indexOf('`', 1); hole(end < 0 ? rest.length : end + 1, 'a command substitution'); }
    else return false;
    return true;
  };

  while (i < code.length) {
    const c = code[i]!;
    if (c === '\\') {
      if (code[i + 1] === '\n') { line++; i += 2; continue; }
      add(code[i + 1] ?? ''); i += 2; continue;
    }
    if (c === "'") {
      const end = code.indexOf("'", i + 1);
      if (end < 0) { add(code.slice(i + 1)); broken = 'unclosed single quote'; break; }
      const text = code.slice(i + 1, end);
      add(text); line += text.split('\n').length - 1; i = end + 1; continue;
    }
    if (c === '"') {
      add(''); i++;
      while (i < code.length && code[i] !== '"') {
        if (code[i] === '\\' && /["\\$`\n]/.test(code[i + 1] ?? '')) { if (code[i + 1] === '\n') line++; else add(code[i + 1]!); i += 2; continue; }
        if ((code[i] === '$' || code[i] === '`') && expansion()) continue;
        if (code[i] === '\n') line++;
        add(code[i]!); i++;
      }
      if (i >= code.length) broken = 'unclosed double quote';
      i++; continue;
    }
    if ((c === '$' || c === '`') && expansion()) continue;
    if (c === '\n') {
      endCommand(); line++; i++;
      const fedToShell = commands.at(-1)?.words.some((w) => SHELL_PROGRAM.test(w));
      for (const mark of heredocs) {
        const from = i, fromLine = line;
        while (i < code.length) {
          const end = code.indexOf('\n', i), stop = end < 0 ? code.length : end;
          const text = code.slice(i, stop).trim();
          i = Math.min(code.length, stop + 1); line++;
          if (text === mark) break;
        }
        if (fedToShell && CALLS_CURL.test(code.slice(from, i))) problems.push({ line: fromLine, reason: 'curl inside a script passed to another shell is not read' });
      }
      heredocs = [];
      continue;
    }
    if (c === '#' && word === null) { while (i < code.length && code[i] !== '\n') i++; continue; }
    if (/\s/.test(c)) { endWord(); i++; continue; }
    if ((c === '<' || c === '>') && code[i + 1] === '(') { hole(closeBracket(code, i + 1) - i, 'a process substitution'); continue; }
    if (c === '<') {
      // Docs often write https://host/things/<id> without quotes. Read that as a placeholder.
      const name = /^<(?:[A-Za-z][\w .-]*|[^<>\s|;&()'"`]+)>/.exec(code.slice(i));
      if (name) { add(HOLE); placeholder = true; i += name[0].length; continue; }
      const here = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(code.slice(i));
      if (here) { endWord(); heredocs.push(here[2]!); i += here[0].length; continue; }
      endWord(); skipNext = true; i += code[i + 1] === '<' ? 2 : 1; continue;
    }
    if (c === '>') {
      if (word !== null && /^[0-9]$/.test(word)) word = null; // 2>file
      endWord(); i += code[i + 1] === '>' ? 2 : 1;
      if (code[i] === '&') { i++; while (/[0-9-]/.test(code[i] ?? '')) i++; } else skipNext = true;
      continue;
    }
    if (c === '(' && word !== null) {
      const empty = /^\(\s*\)/.exec(code.slice(i)); // name() { … }
      if (empty) { add('()'); i += empty[0].length; continue; }
      if (/^[A-Za-z_]\w*\+?=$/.test(word)) { hole(closeBracket(code, i) - i, 'an array'); continue; }
      broken ??= 'an unquoted ( inside a word is a shell syntax error; put the URL in quotes';
      add(c); i++; continue;
    }
    // https://host/path?a=1&b=2 without quotes: the shell runs it in the background and drops b.
    if (c === '&' && (word as string | null)?.includes('?') && /[\w[]/.test(code[i + 1] ?? '')) cutUrl = true;
    if (c === '|' || c === ';' || c === '&') { endCommand(); i++; continue; }
    if (c === ')' && broken && word !== null) { add(c); i++; continue; } // closes the stray ( above
    if (c === '(' || c === ')') { endCommand(); i++; continue; }
    add(c); i++;
  }
  endCommand();
  return { commands, problems };
}
