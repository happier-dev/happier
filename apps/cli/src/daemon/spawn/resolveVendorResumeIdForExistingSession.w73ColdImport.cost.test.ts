import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(here, '../../..');
const repoRoot = resolve(cliRoot, '../..');

describe('resolveVendorResumeIdForExistingSession cold-import barrel cut cost contract (W73)', () => {
  it('imports without pulling @happier-dev/agents root barrel or monolithic @happier-dev/protocol/actions/actionSpecs', () => {
    const targetUrl = pathToFileURL(resolve(here, 'resolveVendorResumeIdForExistingSession.ts')).href;
    const registerPath = resolve(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs');
    const script = `
      import { registerHooks } from 'node:module';
      const hits = [];
      registerHooks({
        resolve(specifier, context, nextResolve) {
          const res = nextResolve(specifier, context);
          if (res.url && (res.url.includes('/actions/actionSpecs.') || res.url.includes('packages/agents/src/index.'))) {
            hits.push({ specifier, url: res.url });
          }
          return res;
        },
      });
      await import(${JSON.stringify(targetUrl)});
      console.log(JSON.stringify({ hits }));
    `;
    const stdout = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', registerPath, '--input-type=module', '-e', script],
      {
        cwd: cliRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          NODE_DISABLE_COMPILE_CACHE: '1',
          HAPPIER_DISABLE_COMPILE_CACHE: '1',
        },
        timeout: 60_000,
      },
    );
    const parsed = JSON.parse(stdout.trim().split('\n').at(-1)!) as { hits: Array<{ specifier: string; url: string }> };
    expect(parsed.hits).toEqual([]);
  }, 60_000);
});
