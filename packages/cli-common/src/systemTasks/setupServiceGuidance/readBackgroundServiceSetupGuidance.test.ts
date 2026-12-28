import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import { renderSystemdServiceUnit } from '../../service/systemd.js';
import { readBackgroundServiceSetupGuidance } from './readBackgroundServiceSetupGuidance.js';

it.runIf(process.platform === 'linux')('keeps the existing alpha daemon when setup uses the ring’s default state directory', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-alpha-service-guidance-'));
    const alphaHome = join(home, '.happier-alpha');
    const unitDir = join(home, '.config', 'systemd', 'user');
    const binDir = join(home, 'bin');
    try {
        await mkdir(unitDir, { recursive: true });
        await mkdir(binDir);
        await writeFile(join(unitDir, 'happier-daemon-alpha.default.service'), renderSystemdServiceUnit({
            description: 'Happier Alpha background service',
            execStart: [join(alphaHome, 'cli-alpha', 'current', 'happier'), 'daemon', 'start-sync'],
            env: {
                HAPPIER_HOME_DIR: alphaHome,
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'alpha',
                HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            },
        }));
        await writeFile(join(binDir, 'systemctl'),
            "#!/bin/sh\nprintf '%s\\n' 'ActiveState=active' 'UnitFileState=enabled'\n", { mode: 0o700 });
        vi.stubEnv('HOME', home);
        vi.stubEnv('HAPPIER_DAEMON_SERVICE_USER_HOME_DIR', home);
        vi.stubEnv('PATH', binDir);
        vi.stubEnv('HAPPIER_STACK_CLI_HOME_DIR', undefined);
        vi.stubEnv('HAPPIER_HOME_DIR', undefined);

        const guidance = await readBackgroundServiceSetupGuidance({
            targetReleaseChannel: 'alpha',
            targetServerUrl: 'http://127.0.0.1:3005',
            serviceTarget: { targetMode: 'default-following', followedServerId: 'personal-home' },
        });
        expect(guidance).toMatchObject({
            exactDefaultServiceExists: true,
            exactDefaultServiceRunning: true,
            shouldPromptForServiceReplacement: false,
        });
    } finally {
        vi.unstubAllEnvs();
        await rm(home, { recursive: true, force: true });
    }
});
