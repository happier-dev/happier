import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export async function databaseWorkbenchConnectedAccount(resources, service, command) {
    if (command.operation === 'connect') {
        await runConnectedAccountCustodyCheck(resources, service, { operation: 'verify', connection: null });
        const receipt = await connectOnCarryingCli(resources, service, command);
        await runConnectedAccountCustodyCheck(resources, service, { operation: 'verify', connection: receipt.connection });
        return receipt;
    }

    assert.equal(command.operation, 'revoke');
    return runConnectedAccountCustodyCheck(resources, service, command);
}

function runConnectedAccountCustodyCheck(resources, service, command) {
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

function connectOnCarryingCli(resources, service, { configuration, providerAccountId, token }) {
    const { spec, env, signed } = resources;
    const serviceId = service.pluginId + '/' + service.localId;
    const promptByService = {
        'happier.deploy.supabase/supabase': ['Personal access token', {
            'Organization slug': configuration?.organizationSlug ?? providerAccountId,
            'Project reference': configuration?.projectRef ?? '',
        }],
        'happier.deploy.neon/neon': ['API key', {
            'Organization ID': configuration?.organizationId ?? providerAccountId,
            'Project ID': configuration?.projectId ?? '',
        }],
        'happier.machine.railway/railway-account': ['API token', {}],
    };
    assert(Object.hasOwn(promptByService, serviceId), 'Unsupported Connected Account fixture service');
    const [credentialPrompt, prompts] = promptByService[serviceId];
    const driver = fileURLToPath(new URL('./databaseWorkbenchConnectedAccount.pty.py', import.meta.url));

    return new Promise((resolve, reject) => {
        const child = spawn('python3', [driver, spec.command, ...spec.args,
            '--server', signed.serverId, 'connect', serviceId,
            '--token', '--yes', '--no-open', '--timeout', '120'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
        let receipt = '';
        child.stdout.setEncoding('utf8').on('data', message => { receipt += message; });
        child.stdin.on('error', reject);
        child.on('error', reject);
        child.on('close', code => {
            try {
                const result = JSON.parse(receipt);
                assert.equal(code, 0, 'Disposable Connected Account failed: ' + (result.code ?? 'unknown'));
                assert.equal(result.credentialEntered, true);
                assert.match(result.accountId, /^[A-Za-z0-9_-]+$/u);
                resolve({ connection: { service, accountId: result.accountId } });
            } catch (error) {
                reject(error);
            }
        });
        child.stdin.end(JSON.stringify({ prompts, credentialPrompt, token }));
    });
}
