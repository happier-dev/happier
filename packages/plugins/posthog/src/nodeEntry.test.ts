import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('loads the real PostHog daemon entry in Node', () => {
    const sourceLoader = fileURLToPath(new URL('../../../cli-common/registerSourceRuntime.mjs', import.meta.url));
    const entry = fileURLToPath(new URL('./index.ts', import.meta.url));
    const result = spawnSync(process.execPath, [
        '--conditions=happier-source',
        '--import', sourceLoader,
        entry,
    ], { encoding: 'utf8' });

    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
});
