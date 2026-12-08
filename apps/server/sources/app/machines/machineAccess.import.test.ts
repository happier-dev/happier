import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const serverDirectory = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const sourceRuntime = resolve(serverDirectory, '../../packages/cli-common/registerSourceRuntime.mjs');

describe('server cold imports', () => {
    it.each(['app/machines/machineAccess.ts', 'app/api/api.ts'])(
        'loads %s without an import cycle initialization error', modulePath => {
            const result = spawnSync(process.execPath, [
                '--conditions=happier-source', '--import', sourceRuntime, '-e',
                `await import('./sources/${modulePath}')`,
            ], { cwd: serverDirectory, encoding: 'utf8' });
            expect(result.error).toBeUndefined();
            expect(result.status, result.stderr).toBe(0);
        },
        60_000,
    );
});
