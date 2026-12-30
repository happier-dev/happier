import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

const cli = resolve(import.meta.dirname, '../..');
const loader = resolve(cli, '../../packages/cli-common/registerSourceRuntime.mjs');
const entry = resolve(cli, 'src/index.ts');

async function runRepairCli(args: string[]) {
    const scratch = await mkdtemp(resolve(tmpdir(), 'happier-repair-access-cli-'));
    const script = [
        // Model the local OS privilege boundary without depending on the test runner's uid.
        'process.getuid = () => 1000;',
        `process.argv.splice(1, 0, ${JSON.stringify(entry)});`,
        `await import(${JSON.stringify(pathToFileURL(entry).href)});`,
    ].join(' ');
    try {
        return await new Promise<{ code: number | string | null | undefined; stdout: string; stderr: string }>((done, reject) => {
            execFile(process.execPath, [
                '--conditions=happier-source', '--import', loader, '--input-type=module', '-e', script, '--', 'machine', ...args,
            ], {
                cwd: cli,
                env: {
                    HAPPIER_HOME_DIR: scratch,
                    HAPPIER_SERVER_URL: 'https://127.0.0.1:1',
                    HAPPIER_LOCAL_SERVER_URL: 'https://127.0.0.1:1',
                    HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
                    HAPPIER_CLI_UPDATE_CHECK: '0',
                },
                timeout: 30_000,
            }, (error, stdout, stderr) => {
                if (error?.killed) { reject(error); return; }
                done({ code: error ? error.code : 0, stdout, stderr });
            });
        });
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
}

it('exposes local repair removal and refuses a non-root caller without a Home', async () => {
    const help = await runRepairCli(['--help']);
    expect(help).toMatchObject({ code: 0, stdout: expect.stringContaining('happier machine repair-access remove') });
    const removed = await runRepairCli(['repair-access', 'remove']);
    expect(removed).toMatchObject({ code: 1, stderr: expect.stringContaining('needs_admin_to_remove_repair_access') });
}, 35_000);

it('refuses a caller-supplied argument to local repair removal', async () => {
    const result = await runRepairCli(['repair-access', 'remove', 'authorized_keys']);
    expect(result).toMatchObject({ code: 1, stderr: expect.stringContaining('Usage: happier machine repair-access remove') });
}, 35_000);
