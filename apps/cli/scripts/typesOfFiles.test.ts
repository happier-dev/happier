import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { typesOfFiles } from './typesOfFiles.mjs';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function checkout(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'types-of-files-')); roots.push(root);
  const options = { module: 'ESNext', moduleResolution: 'bundler', target: 'ESNext', strict: true, lib: ['es2024'], types: [], skipLibCheck: true };
  const all: Record<string, string> = {
    'apps/cli/tsconfig.json': JSON.stringify({ compilerOptions: options }),
    'apps/cli/tsconfig.test-ui.json': JSON.stringify({ extends: './tsconfig.json', compilerOptions: { lib: ['es2024'] } }),
    'apps/server/tsconfig.json': JSON.stringify({ compilerOptions: options }),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); }
  return root;
}

describe('typesOfFiles', () => {
  it('reports the errors of the named files, tests too, and of no others', async () => {
    const root = checkout({
      'apps/cli/src/used.ts': 'export const used: string = 1;\n',
      'apps/cli/src/named.test.ts': "import { used } from '@/used';\nexport const wrong: number = used;\n",
      'apps/server/sources/a.ts': 'export const a: number = "a";\n',
    });
    const { errors } = await typesOfFiles(root, ['apps/cli/src/named.test.ts', './apps/server/sources/a.ts', 'apps/cli/src/gone.ts', 'README.md']);
    expect(errors.map(error => error.split(': error')[0])).toEqual(['apps/cli/src/named.test.ts(2,14)', 'apps/server/sources/a.ts(1,14)']);
  });

  it('finds what only a declaration shows', async () => {
    const root = checkout({ 'apps/cli/src/a.ts': 'const hidden = Symbol();\nexport class A { private [hidden] = 1; static make() { return class { protected inner = 1; }; } }\n' });
    expect((await typesOfFiles(root, ['apps/cli/src/a.ts'])).errors.join()).toContain('TS4094');
  });

  it("keeps React Native's types out of every test but those with App code", async () => {
    const root = checkout({
      'node_modules/@happier-dev/plugin-ui/index.d.ts': "import 'react-native';\nexport const Button: string;\n",
      'node_modules/react-native/index.d.ts': 'declare global { const timer: number; }\nexport {};\n',
      'apps/cli/src/plugin.ts': "export { Button } from '@happier-dev/plugin-ui';\n",
      'apps/cli/src/plain.test.ts': "import './plugin';\nexport const seen = typeof timer;\n",
      'apps/ui/sources/screen.ts': "import 'react-native';\nexport const screen = 1;\n",
      'apps/cli/src/screen.testkit.ts': "export * from '../../ui/sources/screen';\n",
      'apps/cli/src/screen.test.ts': "import './screen.testkit';\nexport const seen: string = timer;\n",
    });
    const { errors } = await typesOfFiles(root, ['apps/cli/src/screen.test.ts', 'apps/cli/src/plain.test.ts']);
    expect(errors.map(error => error.replace(/: error (TS\d+).*/su, ' $1'))).toEqual(['apps/cli/src/plain.test.ts(2,28) TS2304', 'apps/cli/src/screen.test.ts(2,14) TS2322']);
  });
});
