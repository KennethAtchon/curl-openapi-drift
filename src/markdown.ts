// Finds fenced code blocks that could hold shell commands. Pure text in, blocks out.
export interface Block { code: string; line: number; lang: string }

const SHELL = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'curl', 'terminal', 'shell-session', 'shellsession']);

export function shellBlocks(markdown: string): Block[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*(?:>\s*)*)(`{3,}|~{3,})\s*([^\s`{]*)/.exec(lines[i]!);
    if (!open) continue;
    const [, prefix, fence, lang] = open as unknown as [string, string, string, string];
    const close = new RegExp(`^\\s*(?:>\\s*)*\\${fence[0]}{${fence.length},}\\s*$`);
    const body: string[] = [];
    const start = i + 1;
    for (i++; i < lines.length && !close.test(lines[i]!); i++) {
      const text = lines[i]!;
      body.push(prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text);
    }
    if (SHELL.has(lang.toLowerCase())) blocks.push({ code: body.join('\n'), line: start + 1, lang });
  }
  return blocks;
}
