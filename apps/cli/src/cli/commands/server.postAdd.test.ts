import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';
import { describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readSettings } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import { handleServerCommand } from './server';

const { question } = vi.hoisted(() => ({
    question: vi.fn((_prompt: string, answer: (value: string) => void) => answer('n')),
}));

vi.mock('node:readline', async (importOriginal) => {
    const { EventEmitter } = await import('node:events');
    return {
        ...await importOriginal<typeof import('node:readline')>(),
        createInterface: () => {
            const input = new EventEmitter();
            return Object.assign(input, { question, close: () => input.emit('close') });
        },
    };
});

const envKeys = [
    'HAPPIER_HOME_DIR',
    'HAPPIER_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_DAEMON_SERVICE_PLATFORM',
    'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR',
    'HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR',
] as const;

let envScope = createEnvKeyScope(envKeys);

function writeInstalledDefaultFollowingServiceFixture(homeDir: string, happierHomeDir: string): void {
    const installedPath = join(homeDir, '.config', 'systemd', 'user', 'happier-daemon.default.service');
    mkdirSync(dirname(installedPath), { recursive: true });
    writeFileSync(
        installedPath,
        renderSystemdServiceUnit({
            description: 'Happier CLI daemon (default)',
            execStart: ['/Users/tester/.happier/cli/current/happier', 'daemon', 'start-sync'],
            env: {
                HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
                HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
                HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
                HAPPIER_HOME_DIR: happierHomeDir,
            },
            wantedBy: 'default.target',
        }),
        'utf-8',
    );
}

describe('happier server add', () => {
    it('prints follow-up daemon commands in non-interactive mode when --use is set', async () => {
        const home = await createTempDir('happier-server-add-');
        const output = captureConsoleLogAndMuteStdout();

        try {
            process.env.HAPPIER_HOME_DIR = home;
            delete process.env.HAPPIER_SERVER_URL;
            delete process.env.HAPPIER_WEBAPP_URL;
            reloadConfiguration();

            await handleServerCommand([
                'add',
                '--name',
                'Company',
                '--server-url',
                'https://company.example.test',
                '--webapp-url',
                'https://company.example.test',
                '--use',
                '--yes',
            ]);

            const out = output.logs.join('\n');
            expect(out).toContain('happier --server');
            expect(out).toContain('daemon start');
            expect(out).toContain('service install');
            expect(out).not.toContain('daemon service install');
        } finally {
            output.restore();
            envScope.restore();
            envScope = createEnvKeyScope(envKeys);
            reloadConfiguration();
            await removeTempDir(home);
        }
    });

    it('prints follow-up daemon commands in non-interactive mode even when --use is not set', async () => {
        const home = await createTempDir('happier-server-add-no-use-');
        const output = captureConsoleLogAndMuteStdout();

        try {
            process.env.HAPPIER_HOME_DIR = home;
            delete process.env.HAPPIER_SERVER_URL;
            delete process.env.HAPPIER_WEBAPP_URL;
            reloadConfiguration();

            await handleServerCommand([
                'add',
                '--name',
                'Company',
                '--server-url',
                'https://company.example.test',
                '--webapp-url',
                'https://company.example.test',
                '--yes',
            ]);

            const out = output.logs.join('\n');
            expect(out).toContain('Next steps');
            expect(out).toContain('happier --server');
            expect(out).toContain('daemon start');
            expect(out).toContain('service install');
            expect(out).not.toContain('daemon service install');
        } finally {
            output.restore();
            envScope.restore();
            envScope = createEnvKeyScope(envKeys);
            reloadConfiguration();
            await removeTempDir(home);
        }
    });

    it('prints default-following service guidance without prompting when adding with --yes and --use on a TTY', async () => {
        const home = await createTempDir('happier-server-add-use-followup-');
        const happierHomeDir = join(home, '.happier');
        const output = captureConsoleLogAndMuteStdout();
        const restoreTty = setStdioTtyForTest({ stdin: true, stdout: true });
        question.mockClear();

        try {
            process.env.HAPPIER_HOME_DIR = happierHomeDir;
            process.env.HAPPIER_DAEMON_SERVICE_PLATFORM = 'linux';
            process.env.HAPPIER_DAEMON_SERVICE_USER_HOME_DIR = home;
            process.env.HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR = happierHomeDir;
            delete process.env.HAPPIER_SERVER_URL;
            delete process.env.HAPPIER_WEBAPP_URL;
            writeInstalledDefaultFollowingServiceFixture(home, happierHomeDir);
            reloadConfiguration();

            await handleServerCommand([
                'add',
                '--name',
                'Company',
                '--server-url',
                'https://company.example.test',
                '--webapp-url',
                'https://company.example.test',
                '--use',
                '--yes',
            ]);

            const out = output.logs.join('\n');
            expect(question).not.toHaveBeenCalled();
            expect((await readSettings()).activeServerId).toBe('Company');
            expect(out).toContain('Authenticate Happier against https://company.example.test');
            expect(out).toContain('happier auth login');
            expect(out).toContain('happier service restart');
        } finally {
            restoreTty();
            output.restore();
            envScope.restore();
            envScope = createEnvKeyScope(envKeys);
            reloadConfiguration();
            await removeTempDir(home);
        }
    });
});
