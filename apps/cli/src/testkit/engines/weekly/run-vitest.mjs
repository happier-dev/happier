import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
    resolveSignalExitCode,
    runHeartbeatWrappedCommand,
} from '../../../../../../packages/tests/scripts/runPlaywrightWithHeartbeat.shared.mjs';

const cli = fileURLToPath(new URL('../../../..', import.meta.url));
const root = resolve(cli, '../..');
const config = fileURLToPath(new URL('./vitest.config.ts', import.meta.url));
const reporter = resolve(root, 'packages/tests/scripts/vitestHeartbeatReporter.mjs');
const diagnosticPath = '/work/heartbeat.ndjson';
const quiet = readFileSync('/work/cases', 'utf8').trim().includes('\n') ? ['--silent'] : [];

await runHeartbeatWrappedCommand({
    toolName: 'vitest',
    runLogBaseDir: '/work/logs',
    diagnosticPath,
    config,
    command: process.execPath,
    args: [
        resolve(root, 'node_modules/vitest/vitest.mjs'),
        'run', '--config', config, ...quiet, '--reporter=default', `--reporter=${reporter}`,
    ],
    spawnOptions: {
        cwd: cli,
        stdio: 'inherit',
        env: { ...process.env, HAPPIER_CI_DIAGNOSTIC_PATH: diagnosticPath },
    },
    resolveExitCode: ({ code, signal }) => code ?? resolveSignalExitCode(signal),
});
