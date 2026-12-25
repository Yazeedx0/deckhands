import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const SCRIPTS = ['format:check', 'lint', 'typecheck', 'type-check', 'test'];

/** A first guess at how a project is set up and checked. The owner confirms or edits it. */
export async function suggestCommands(folder: string): Promise<{ setup: string[]; checks: string[] }> {
  const has = (file: string) => access(join(folder, file)).then(() => true, () => false);
  if (await has('package.json')) {
    const { scripts = {} } = await readFile(join(folder, 'package.json'), 'utf8').then(JSON.parse).catch(() => ({})) as { scripts?: Record<string, string> };
    const [manager, install] = await has('pnpm-lock.yaml') ? ['pnpm', 'pnpm install --frozen-lockfile']
      : await has('yarn.lock') ? ['yarn', 'corepack yarn install']
        : ['npm', await has('package-lock.json') ? 'npm ci' : 'npm install'];
    const useful = SCRIPTS.filter((name) => scripts[name] && !scripts[name].includes('no test specified'));
    return { setup: [install], checks: useful.map((name) => `${manager} run ${name}`) };
  }
  const python = await has('requirements.txt') ? '-r requirements.txt' : await has('pyproject.toml') ? '-e .' : undefined;
  if (python) return { setup: ['python3 -m venv .venv', `.venv/bin/pip install ${python}`], checks: ['.venv/bin/python -m pytest'] };
  return { setup: [], checks: [] };
}
