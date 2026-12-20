import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function databaseWorkbenchConnectedAccount(resources, service, command) {
    const root = new URL('../../../../../', import.meta.url);
    const register = fileURLToPath(new URL('packages/cli-common/registerSourceRuntime.mjs', root));
    const driver = fileURLToPath(new URL('./databaseWorkbenchConnectedAccount.child.mjs', import.meta.url));
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--conditions=happier-source', '--import', register, driver], {
            cwd: fileURLToPath(root), env: { ...resources.env,
                TSX_TSCONFIG_PATH: fileURLToPath(new URL('apps/cli/tsconfig.runtime.json', root)) }, stdio: ['pipe', 'pipe', 'ignore'],
        });
        let output = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        child.stdin.on('error', reject);
        child.on('error', reject);
        child.on('close', code => {
            if (code !== 0) return reject(new Error('Disposable Account connection failed'));
            try { resolve(JSON.parse(output.trim().split('\n').at(-1))); }
            catch { reject(new Error('Disposable Account connection returned no receipt')); }
        });
        child.stdin.end(JSON.stringify({ ...command, home: resources.home, accountId: resources.accountId,
            profile: resources.signed.serverId, machineId: resources.signed.machineId, service }));
    });
}
