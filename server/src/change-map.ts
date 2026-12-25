import { spawn } from 'node:child_process';
import { posix } from 'node:path';

export type Risk = 'login and permissions' | 'payments' | 'database' | 'deletion' | 'dependencies' | 'configuration';
export type ChangedFile = {
  path: string; status: 'new' | 'changed' | 'deleted'; added: number; removed: number;
  /** tests and generated files are folded away when reading. */
  group: 'code' | 'tests' | 'generated';
  risks: Risk[];
};
export type Link = { from: string; to: string };
export type Change = {
  files: ChangedFile[];
  /** Who imports whom, among the files shown. */
  links: Link[];
  /** Unchanged files that a changed file imports, or that import one. */
  surroundings: string[];
  /** Surrounding files left out to keep the map readable. */
  hidden?: number;
};
export type ReadingOrder = { first: { file: string; reason: string }[]; then: string[]; skim: string[] };

const SCRIPT = /\.[cm]?[jt]sx?$/;
const MAX_SOURCES = 5_000;
const MAX_SURROUNDINGS = 12;

/** Describes a change from the code itself. repository can be a bare one. */
export async function readChange(repository: string, base: string, head: string): Promise<Change> {
  const [counts, states, list] = await Promise.all([
    git(repository, ['diff', '--numstat', ...PLAIN, '-z', base, head]),
    git(repository, ['diff', '--name-status', ...PLAIN, '-z', base, head]),
    git(repository, ['ls-tree', '-r', '--name-only', '-z', head]),
  ]);
  const size = new Map(counts.split('\0').filter(Boolean).map((line) => {
    const [added, removed, ...path] = line.split('\t');
    return [path.join('\t'), { added: Number(added) || 0, removed: Number(removed) || 0 }]; // Binary files count as "-".
  }));
  const fields = states.split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const path = fields[i + 1]!;
    const status = fields[i] === 'A' ? 'new' : fields[i] === 'D' ? 'deleted' : 'changed';
    files.push({ path, status, ...(size.get(path) ?? { added: 0, removed: 0 }), group: groupOf(path), risks: [] });
  }
  await Promise.all(files.map(async (file) => { file.risks = await risksOf(repository, base, head, file); }));

  const present = new Set(list.split('\0').filter(Boolean));
  const { links, surroundings, hidden } = await connect(repository, head, present, new Set(files.map((f) => f.path)));
  return { files, links, surroundings, ...(hidden > 0 && { hidden }) };
}

/** What to read first. A file that nobody mentioned is still always listed. */
export function readingOrder(change: Change, suggested: { file: string; reason: string }[]): ReadingOrder {
  const left = new Map(change.files.map((file) => [file.path, file]));
  const first = suggested.filter(({ file }) => left.delete(file));
  const rest = [...left.values()];
  return {
    first,
    then: rest.filter((f) => f.group === 'code')
      .sort((a, b) => b.risks.length - a.risks.length || (b.added + b.removed) - (a.added + a.removed) || a.path.localeCompare(b.path))
      .map((f) => f.path),
    skim: rest.filter((f) => f.group !== 'code').map((f) => f.path).sort(),
  };
}

export function filePatch(repository: string, base: string, head: string, path: string): Promise<string> {
  return git(repository, ['diff', ...PLAIN, base, head, '--', `:(literal)${path}`]);
}

/** A simple version of the map that GitHub draws in the PR description. */
export function mapAsMermaid(change: Change): string {
  const files = change.files.filter((f) => f.group === 'code').slice(0, 30);
  const ids = new Map([...files.map((f) => f.path), ...change.surroundings].map((path, i) => [path, `n${i}`]));
  const label = (path: string, note = '') => `["${path.replace(/[^\w./@ -]/g, '_').replaceAll('--', '__')}${note}"]`;
  return ['```mermaid', 'graph LR',
    ...files.map((f) => `  ${ids.get(f.path)}${label(f.path, `<br/>+${f.added} -${f.removed}${f.risks.length ? `<br/>${f.risks.join(', ')}` : ''}`)}:::${f.status}`),
    ...change.surroundings.map((path) => `  ${ids.get(path)}${label(path)}`),
    ...change.links.filter((l) => ids.has(l.from) && ids.has(l.to)).map((l) => `  ${ids.get(l.from)} --> ${ids.get(l.to)}`),
    '  classDef new stroke:#46d391,stroke-width:3px', '  classDef changed stroke:#63abff,stroke-width:3px', '  classDef deleted stroke:#ff6b6b,stroke-width:3px',
    '```'].join('\n');
}

function groupOf(path: string): ChangedFile['group'] {
  const name = posix.basename(path);
  if (/(^|\/)(node_modules|dist|build|vendor|__snapshots__)\//.test(path) || /\.(lock|snap|map)$|\.min\.|[-.]lock\.|^go\.sum$/.test(name)) return 'generated';
  if (/(^|\/)(tests?|__tests__|specs?|e2e)\//.test(path) || /[._](test|spec)\.|^test_|_test\./.test(name)) return 'tests';
  return 'code';
}

const word = (words: string) => new RegExp(`(^|[/._-])(${words})s?([/._-]|$)`, 'i');
const LOGIN = word('auth|authn|authz|authentication|authorization|login|logout|session|permission|password|oauth|token|credential|role');
const PAYMENT = word('payment|billing|invoice|checkout|stripe|subscription|refund');
const DATABASE = /(^|\/)migrations?\/|\.sql$|(^|\/)schema\.(prisma|rb)$/i;
const DEPENDENCIES = /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|pom\.xml|build\.gradle(\.kts)?)$/;
const CONFIGURATION = /(^|\/)(Dockerfile[^/]*|\.env[^/]*|[^/]+\.config\.[^/]+|tsconfig[^/]*\.json|\.github\/.+)$|\.(ya?ml|toml|ini)$/i;

async function risksOf(repository: string, base: string, head: string, file: ChangedFile): Promise<Risk[]> {
  const risks: Risk[] = [];
  if (file.status === 'deleted') risks.push('deletion');
  if (file.group !== 'code') return risks;
  if (LOGIN.test(file.path)) risks.push('login and permissions');
  if (PAYMENT.test(file.path)) risks.push('payments');
  if (DATABASE.test(file.path)) risks.push('database');
  if (posix.basename(file.path) === 'package.json') {
    const [before, after] = await Promise.all([base, head].map((at) => packagesAt(repository, at, file.path)));
    risks.push(before === after ? 'configuration' : 'dependencies');
  } else if (DEPENDENCIES.test(file.path)) risks.push('dependencies');
  else if (CONFIGURATION.test(file.path)) risks.push('configuration');
  return risks;
}

async function packagesAt(repository: string, commit: string, path: string): Promise<string> {
  try {
    const json = JSON.parse(await git(repository, ['show', `${commit}:${path}`]));
    return JSON.stringify([json.dependencies, json.devDependencies, json.peerDependencies, json.optionalDependencies]);
  } catch { return 'none'; } // Not there at this commit, or not valid JSON.
}

async function connect(repository: string, head: string, present: Set<string>, changed: Set<string>) {
  const sources = [...present].filter((p) => (SCRIPT.test(p) || p.endsWith('.py')) && groupOf(p) !== 'generated')
    // If there are too many files, the changed ones must still be read.
    .sort((a, b) => Number(changed.has(b)) - Number(changed.has(a))).slice(0, MAX_SOURCES);
  const configs = [...present].filter((p) => /(^|\/)tsconfig\.json$/.test(p));
  const texts = await readAll(repository, head, [...sources, ...configs]);
  const aliases = configs.map((path) => aliasesIn(path, texts.get(path) ?? '')).sort((a, b) => b.folder.length - a.folder.length);

  const links = new Map<string, Link>();
  for (const from of sources) {
    const text = texts.get(from) ?? '';
    for (const to of from.endsWith('.py') ? pythonImports(from, text, present) : scriptImports(from, text, present, aliases)) {
      if (to !== from && (changed.has(from) || changed.has(to))) links.set(`${from}\0${to}`, { from, to });
    }
  }
  const around = new Set([...links.values()].flatMap((l) => [l.from, l.to]).filter((path) => !changed.has(path)));
  const surroundings = [...around].sort().slice(0, MAX_SURROUNDINGS);
  const shown = new Set([...changed, ...surroundings]);
  return {
    links: [...links.values()].filter((l) => shown.has(l.from) && shown.has(l.to)),
    surroundings, hidden: around.size - surroundings.length,
  };
}

type Aliases = { folder: string; paths: { prefix: string; suffix: string; targets: string[] }[] };

function aliasesIn(path: string, text: string): Aliases {
  const folder = posix.dirname(path);
  try {
    // tsconfig files may have comments and trailing commas.
    const plain = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '$1').replace(/,(\s*[}\]])/g, '$1');
    const { baseUrl = '.', paths = {} } = JSON.parse(plain).compilerOptions ?? {};
    return { folder, paths: Object.entries(paths as Record<string, string[]>).map(([pattern, targets]) => {
      const [prefix = '', suffix = ''] = pattern.split('*');
      return { prefix, suffix, targets: targets.map((t) => posix.join(folder, baseUrl, t)) };
    }) };
  } catch { return { folder, paths: [] }; } // Without readable settings there are just no aliases.
}

const SCRIPT_IMPORT = /(?:\bimport|\bexport)\s+(?:[^'"`;()]*?\sfrom\s+)?['"]([^'"\n]+)['"]|\b(?:import|require)\(\s*['"]([^'"\n]+)['"]/g;
const ENDINGS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];

function* scriptImports(from: string, text: string, present: Set<string>, all: Aliases[]): Generator<string> {
  const aliases = all.find(({ folder }) => folder === '.' || from.startsWith(`${folder}/`));
  for (const match of text.matchAll(SCRIPT_IMPORT)) {
    const target = (match[1] ?? match[2])!;
    const places = target.startsWith('.')
      ? [posix.join(posix.dirname(from), target)]
      : (aliases?.paths ?? []).filter((a) => target.startsWith(a.prefix) && target.endsWith(a.suffix))
        .flatMap((a) => a.targets.map((t) => t.replace('*', target.slice(a.prefix.length, target.length - a.suffix.length))));
    const found = places.flatMap((place) => {
      const bare = place.replace(/\.[cm]?jsx?$/, '');
      return [place, ...ENDINGS.map((e) => place + e), ...ENDINGS.map((e) => bare + e), ...ENDINGS.map((e) => `${place}/index${e}`)];
    }).find((path) => present.has(path));
    if (found) yield found;
  }
}

function* pythonImports(from: string, text: string, present: Set<string>): Generator<string> {
  const folder = posix.dirname(from);
  const parents: string[] = [];
  for (let at = folder; ; at = posix.dirname(at)) { parents.push(at); if (at === '.') break; }
  const find = (roots: string[], module: string) => roots
    .flatMap((root) => { const path = posix.join(root, ...module.split('.')); return [`${path}.py`, `${path}/__init__.py`]; })
    .find((path) => present.has(path));
  for (const match of text.matchAll(/^[ \t]*(?:from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+\(?([\w, \t]+)|import[ \t]+([\w., \t]+))/gm)) {
    const [, dots = '', module = '', names = '', plain] = match;
    if (plain) {
      for (const name of plain.split(',')) { const found = find(parents, name.trim().split(/\s/)[0]!); if (found) yield found; }
      continue;
    }
    const roots = dots ? [posix.join(folder, ...Array<string>(dots.length - 1).fill('..'))] : parents;
    // "from package import module" can name a file inside the package.
    const inside = names.split(',').map((n) => n.trim().split(/\s/)[0]!).filter(Boolean).map((n) => find(roots, module ? `${module}.${n}` : n)).filter((p) => p !== undefined);
    if (inside.length > 0) yield* inside;
    else { const found = module && find(roots, module); if (found) yield found; }
  }
}

// A repository's own settings must not run programs or change the output.
const PLAIN = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color'];

async function readAll(repository: string, commit: string, paths: string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const names = paths.filter((path) => !path.includes('\n'));
  const out = await gitBytes(repository, ['cat-file', '--batch'], names.map((path) => `${commit}:${path}\n`).join(''));
  let at = 0;
  for (const path of names) {
    const end = out.indexOf(10, at);
    const size = Number(out.toString('utf8', at, end).split(' ')[2]);
    if (!Number.isInteger(size)) { at = end + 1; continue; } // "missing" has no content.
    texts.set(path, out.toString('utf8', end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return texts;
}

const git = async (repository: string, args: string[]) => (await gitBytes(repository, args)).toString('utf8');

function gitBytes(repository: string, args: string[], input = ''): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', repository, ...args], { timeout: 60_000 });
    const chunks: Buffer[] = [];
    let problem = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => { problem += chunk; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`git ${args[0]} failed: ${problem.trim()}`))));
    child.stdin.on('error', () => { /* Reported by its exit code. */ });
    child.stdin.end(input);
  });
}
