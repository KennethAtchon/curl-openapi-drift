#!/usr/bin/env node
// Reads files, prints findings. Makes no network requests and never runs the commands it reads.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { checkMarkdown, type Finding } from './check.ts';
import { readSpec } from './openapi.ts';

const USAGE = `Usage: node src/cli.ts --spec openapi.json [--json] [--allow-unverified] <docs folder or .md file>...

Exit codes: 0 all examples match, 1 at least one mismatch, 2 bad input, 3 nothing wrong found but something could not be verified.`;

function markdownFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.') && e.name !== 'node_modules')
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => (e.isDirectory() ? markdownFiles(join(path, e.name)) : /\.(mdx?|markdown)$/i.test(e.name) ? [join(path, e.name)] : []));
}

function main(argv: string[]): number {
  let spec: string | undefined, json = false, allow = false;
  const targets: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--spec') spec = argv[++i];
    else if (arg === '--json') json = true;
    else if (arg === '--allow-unverified') allow = true;
    else if (arg === '--help' || arg === '-h') { console.log(USAGE); return 0; }
    else if (arg.startsWith('-')) { console.error(`Unknown option ${arg}\n\n${USAGE}`); return 2; }
    else targets.push(arg);
  }
  if (!spec || !targets.length) { console.error(USAGE); return 2; }

  const results: (Finding & { file: string })[] = [];
  try {
    const routes = readSpec(readFileSync(spec, 'utf8'));
    for (const file of targets.flatMap(markdownFiles)) results.push(...checkMarkdown(readFileSync(file, 'utf8'), routes).map((f) => ({ file, ...f })));
  } catch (error) {
    console.error(`Could not check: ${(error as Error).message}`);
    return 2;
  }

  const count = (status: string) => results.filter((r) => r.status === status).length;
  const summary = { matched: count('ok'), mismatched: count('mismatch'), unverified: count('unverified') };
  if (json) console.log(JSON.stringify({ summary, results }, null, 2));
  else {
    const label = { ok: 'match     ', mismatch: 'MISMATCH  ', unverified: 'unverified' };
    for (const r of results) {
      console.log(`${label[r.status]}  ${r.file}:${r.line}  ${r.request ?? r.command.replace(/\s+/g, ' ').slice(0, 90)}`);
      for (const message of r.messages) console.log(`              ${message}`);
    }
    if (results.length) console.log(`\n${results.length} curl requests: ${summary.matched} match, ${summary.mismatched} mismatch, ${summary.unverified} unverified. Only method, path and query names were checked.`);
    else console.log('No curl examples found, so nothing was verified.');
  }
  if (summary.mismatched) return 1;
  return (summary.unverified || !results.length) && !allow ? 3 : 0;
}

process.exitCode = main(process.argv.slice(2));
