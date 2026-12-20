import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';

import { resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { probeAgentCliForInstall } from './cliSnapshot';

it.skipIf(process.platform === 'win32')('verifies a vendor-installed Kimi CLI before a shell adds it to PATH', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-kimi-vendor-install-'));
    try {
        const executable = join(home, '.kimi-code', 'bin', 'kimi');
        await mkdir(dirname(executable), { recursive: true });
        await writeFile(executable, '#!/bin/sh\n[ "$1" = --version ] || exit 1\nprintf "2.10.1\\n"\n', { mode: 0o755 });

        const verified = await probeAgentCliForInstall({
            runtimeSpec: resolveAgentCliRuntimeSpecForLookupId('kimi'),
            env: { HOME: home, HAPPIER_HOME_DIR: join(home, '.happier'), PATH: join(home, 'unrelated-bin') },
        });

        expect(verified).toMatchObject({ available: true, installed: true, resolvedPath: executable, version: '2.10.1' });
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});
