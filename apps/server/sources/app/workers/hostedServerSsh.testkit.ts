import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createManagedBootstrapSshKeyPair, readManagedBootstrapSshPublicKey } from '@happier-dev/cli-common/machines/managed';
import { createMachineSetupEffectPlan, type MachineSetupStepObservationV1 } from '@happier-dev/cli-common/machineSetup';
import { MachineEffectInternalRequestSchema } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { randomBytes } from 'node:crypto';
import { createHostedPlainGuest, type HostedGuestRegistrationTransport } from './hostedPlainGuest.testkit';

type SshRequest = Readonly<{ program: 'ssh' | 'ssh-keyscan' | 'scp'; args: readonly string[]; files: readonly string[]; stdin: string }>;
type SshAnswer = Readonly<{ status: number; stdout?: string; stderr?: string }>;

/** What the provider handed the new server at creation decides who may log in and which host key it presents. */
function readCloudInit(userData: string) {
    const { users, ssh_keys } = JSON.parse(userData.replace('#cloud-config\n', ''));
    return { login: users[0] as { name: string; ssh_authorized_keys: string[] },
        hostKey: { publicKey: ssh_keys.ed25519_public as string, privateKey: ssh_keys.ed25519_private as string } };
}

/** The OpenSSH programs are the process boundary: they ask this test instead of the network. */
async function installSshPrograms(answer: (request: SshRequest) => Promise<SshAnswer>) {
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', chunk => chunks.push(chunk)).on('end', () => {
            void answer(JSON.parse(Buffer.concat(chunks).toString('utf8')))
                .catch((error: unknown): SshAnswer => ({ status: 255, stderr: String(error) }))
                .then(result => { response.end(JSON.stringify(result)); });
        });
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('The SSH stand-in has no port');
    const directory = await mkdtemp(join(tmpdir(), 'hosted-server-ssh-'));
    const bin = join(directory, 'bin');
    await mkdir(bin);
    for (const program of ['ssh', 'ssh-keyscan', 'scp']) await writeFile(join(bin, program), `#!${process.execPath}
const { readFileSync, statSync } = require('node:fs');
const args = process.argv.slice(2);
const files = args.map(arg => arg.slice(arg.indexOf('=') + 1)).filter(path => path.startsWith('/') && statSync(path, { throwIfNoEntry: false })?.isFile()).map(path => readFileSync(path, 'utf8'));
fetch('http://127.0.0.1:${address.port}', { method: 'POST', body: JSON.stringify({ program: '${program}', args, files, stdin: readFileSync(0, 'utf8') }) })
  .then(response => response.json()).then(({ status, stdout = '', stderr = '' }) => { process.stdout.write(stdout); process.stderr.write(stderr); process.exitCode = status; });
`, { mode: 0o755 });
    process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`;
    return { directory, async close() {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(directory, { recursive: true, force: true });
    } };
}

/** Debian servers as the provider makes them: reachable over SSH with the keys from their creation, and nothing else. */
export async function createHostedSshServers(homeId: string, find: (address: string) => Readonly<{ id: number; userData: string; power: 'on' | 'off' }> | undefined,
    sendGuestRegistration?: HostedGuestRegistrationTransport) {
    const guests = new Map<number, ReturnType<typeof createHostedPlainGuest> & { service: boolean }>();
    const state = {
        /** Answers the host key scan with another server's key. */
        impostor: false,
        /** How many more times the server is still starting when somebody looks. */
        starting: 0,
        unsupported: false,
        /** The provider runs it, but nothing ever answers at its address. */
        unreachable: false,
        /** What it answers instead, or nothing when the command goes ahead. */
        onCommand: undefined as undefined | ((step: string, serverId: number) => Promise<SshAnswer | void> | SshAnswer | void),
    };
    const steps: string[] = [];
    const connections: string[] = [];
    const removedLoginKey = new Map<number, string>();
    const authorizedKeys = (server: Readonly<{ id: number; userData: string }>) =>
        readCloudInit(server.userData).login.ssh_authorized_keys.filter(key => key !== removedLoginKey.get(server.id));
    const commands: string[] = [];
    const guestOf = (id: number) => {
        const known = guests.get(id);
        if (known) return known;
        const made = { ...createHostedPlainGuest(homeId, undefined, undefined, sendGuestRegistration), service: false };
        guests.set(id, made);
        return made;
    };
    async function runCommand(id: number, command: string, stdin: string): Promise<SshAnswer> {
        const step = ['authorized_keys', 'effect-internal', 'installation-public-key', 'enroll-remote', 'useradd', 'os-release', 'uname -s'].find(name => command.includes(name))
            ?? (/service.*install/.test(command) ? 'service' : command.includes('mktemp -d') ? 'stage' : command.includes('id -u happier\'') ? 'uid' : 'other');
        steps.push(step);
        commands.push(command);
        const answered = await state.onCommand?.(step, id);
        if (answered) return answered;
        if (step === 'authorized_keys') {
            removedLoginKey.set(id, stdin.trim());
            return { status: 0 };
        }
        const guest = guestOf(id);
        if (step === 'useradd') return state.unsupported ? { status: 1, stdout: 'dedicated_identity_unsupported\n' } : { status: 0 };
        if (step === 'os-release') return { status: 0, stdout: 'debian\n' };
        if (step === 'uname -s') return { status: 0, stdout: '{"platform":"linux","arch":"x86_64"}\n' };
        if (step === 'uid') return { status: 0, stdout: '1001\n' };
        if (step === 'stage') return { status: 0, stdout: `/tmp/happier-bootstrap-upload.${id}\n` };
        if (step === 'effect-internal') {
            const request = MachineEffectInternalRequestSchema.parse(JSON.parse(stdin.split('\n')[0]!));
            if (request.mode === 'apply') return { status: 0, stdout: `${JSON.stringify({ type: 'result', result: { status: 'applied', completedStepIds: [], daemonRestartRequired: false } })}\n` };
            if (!('steps' in request) || !('basis' in request)) throw new Error('Expected the bootstrap plan');
            const plan = createMachineSetupEffectPlan({ basis: request.basis, steps: request.steps,
                nativeFacts: request.steps.map((item): MachineSetupStepObservationV1 => ({ stepId: item.id, status: 'satisfied', facts: {} })) });
            return { status: 0, stdout: `${JSON.stringify({ type: 'result', result: { status: 'checked', plan } })}\n` };
        }
        if (step === 'service') { guest.service = true; return { status: 0, stdout: await guest.run('daemon') }; }
        return { status: 0, stdout: step === 'other' ? '' : await guest.run(step, stdin) };
    }
    const programs = await installSshPrograms(async ({ program, args, files, stdin }) => {
        connections.push(program);
        const target = args.find(arg => arg.includes('@')) ?? args.at(-1)!;
        const address = target.slice(target.indexOf('@') + 1).split(':')[0]!;
        const server = find(address);
        if (!server || server.power === 'off' || state.unreachable || state.starting-- > 0) return { status: 255, stderr: 'Connection refused' };
        const { login, hostKey } = readCloudInit(server.userData);
        const presented = state.impostor ? createManagedBootstrapSshKeyPair({ randomBytes }).publicKey : hostKey.publicKey;
        if (program === 'ssh-keyscan') return { status: 0, stdout: `${address} ${presented.split(' ').slice(0, 2).join(' ')}\n` };
        const mayLogIn = target.startsWith(`${login.name}@`)
            && files.some(file => file.includes('PRIVATE KEY') && authorizedKeys(server).includes(readManagedBootstrapSshPublicKey(file)));
        const trusted = files.some(file => file.includes(presented.split(' ')[1]!));
        if (!trusted) return { status: 255, stderr: 'Host key verification failed.' };
        if (!mayLogIn) return { status: 255, stderr: 'Permission denied (publickey).' };
        if (program === 'scp') { steps.push('scp'); commands.push('scp'); return { status: 0 }; }
        return await runCommand(server.id, args.at(-1)!, stdin);
    });
    return { state, steps, commands, connections, authorizedKeys, guests, directory: programs.directory, readCloudInit, close: programs.close };
}
