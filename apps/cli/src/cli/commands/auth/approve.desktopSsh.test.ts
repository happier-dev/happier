import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { SystemTaskEventSchema, SystemTaskResultSchema, type SystemTaskResult } from '@happier-dev/protocol/system/tasks/spec';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { captureStdout } from '@/testkit/logger/captureOutput';

import { createLightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { authRoutes } from '../../../../../server/sources/app/api/routes/auth/authRoutes';
import { registerAccountEncryptionRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { db } from '../../../../../server/sources/storage/db';
import { createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';

const ssh = vi.hoisted(() => ({
    install: vi.fn(),
    hostTrust: vi.fn(async () => ({ status: 'trusted' })),
    command: vi.fn(),
    executor: vi.fn(),
    localProcess: vi.fn(),
}));

vi.mock('@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap', async (importOriginal) => ({
    ...await importOriginal<typeof import('@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap')>(),
    installRemoteCli: ssh.install,
}));
vi.mock('../../../../../bootstrap/src/systemTasks/remoteSshBootstrapTasks', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../../../../bootstrap/src/systemTasks/remoteSshBootstrapTasks')>(),
    resolveRemoteSshHostTrustDefault: ssh.hostTrust,
    runRemoteBootstrapCommandDefault: ssh.command,
    createRemoteEnrollmentExecutorDefault: ssh.executor,
}));
vi.mock('../../../../../bootstrap/src/systemTasks/taskRuntime', async (importOriginal) => ({
    ...await importOriginal<typeof import('../../../../../bootstrap/src/systemTasks/taskRuntime')>(),
    runCommandCapture: ssh.localProcess,
}));

import { buildRemoteSshBootstrapMachineSystemTaskSpec } from '../../../../../ui/sources/components/systemTasks/remoteSshBootstrap/buildRemoteSshBootstrapMachineSystemTaskSpec';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
const { runHsetupCli } = await import('../../../../../bootstrap/src/bin/hsetup');

const origin = 'https://ssh-approval.example.test';
const homeServerIdentityId = 'srv_ssh_approval';
const descriptor: HomeConnectionDescriptorV1 = { v: 1, homeServerIdentityId, canonicalServerUrl: origin, revision: 1,
    endpoints: [{ kind: 'https', url: origin }] };
describe.each(['plain', 'e2ee'] as const)('desktop SSH approval Account (%s)', (encryptionMode) => {
    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    it.each([
        'same Account', 'terminal requester', 'missing CLI sign-in', 'other CLI Account',
        'CLI Account changes after preflight', 'older CLI', 'unregistered CLI', 'Restricted CLI',
    ] as const)(
        'uses the admitted Account with %s', async (scenario) => {
            const homeDir = await createTempDir('desktop-ssh-approval-');
            const database = await createLightSqliteHarness({
                tempDirPrefix: 'desktop-ssh-test-home-', initAuth: true, initEncrypt: true,
                env: { HAPPIER_SERVER_IDENTITY_ID: homeServerIdentityId },
            });
            const server = createAuthenticatedTestApp({ authentication: 'real' });
            const approvals: Array<string | undefined> = [];
            const diagnostics: string[] = [];
            const approvalRefusals: number[] = [];
            const restoreNetwork = installAxiosFastifyAdapter({ app: server, origin });
            vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
            vi.stubEnv('HAPPIER_HOME_CARRIER_POLICY', 'standard_only');
            vi.stubEnv('HAPPIER_TAILSCALE_AUTO_PUBLIC_URL', '0');
            vi.stubEnv('HAPPIER_BOOTSTRAP_CLI_PATH', process.execPath);
            const { reloadConfiguration } = await import('@/configuration');
            reloadConfiguration();
            try {
                const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
                const { writeStoredCredentialsForServerId } = await import('@/persistence');
                const { profile } = await adoptServerProfileHomeConnectionDescriptor({ descriptor, observation: 'exact', createIfMissing: true });
                async function createAccount() {
                    const content = tweetnacl.box.keyPair();
                    const encryption = encryptionMode === 'e2ee'
                        ? { type: 'dataKey' as const, publicKey: content.publicKey, machineKey: content.secretKey,
                            contentRoot: new Uint8Array(32).fill(91) }
                        : null;
                    const { id } = await db.account.create({ data: {
                        encryptionMode,
                        ...(encryption ? createSignedAccountContentBinding(content.publicKey) : {}),
                    } });
                    return { id, encryption };
                }
                async function signInTerminal(
                    account: Awaited<ReturnType<typeof createAccount>>,
                    accessClass: 'full' | 'restricted' | 'unregistered' = 'full',
                ) {
                    const token = await auth.createToken(account.id, undefined,
                        { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
                    const signInId = (await auth.verifyToken(token))?.signIn?.id;
                    if (!signInId) throw new Error('Expected a real CLI sign-in');
                    if (accessClass === 'unregistered') return { token, encryption: account.encryption };
                    const machineId = randomUUID();
                    const installationId = randomUUID();
                    await db.machine.create({ data: { id: machineId, accountId: account.id, signInId, accessClass, installationId, metadata: 'test' } });
                    if (accessClass === 'restricted') {
                        const restrictedToken = await auth.createToken(account.id, {
                            restrictedMachine: { v: 1, homeId: homeServerIdentityId, machineId, installationId },
                        }, { signIn: { existing: signInId }, kind: 'restricted_machine', authority: 'account_automation' });
                        if (!await auth.verifyToken(restrictedToken)) throw new Error('Expected a real Restricted CLI sign-in');
                        return { token: restrictedToken, encryption: null };
                    }
                    return { token, encryption: account.encryption };
                }
                const accountA = await createAccount();
                const accountB = await createAccount();
                expect(accountA.id).not.toBe(accountB.id);
                const appToken = await auth.createToken(accountA.id, undefined,
                    { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
                const changesAccount = scenario === 'CLI Account changes after preflight';
                const unregistered = scenario === 'unregistered CLI';
                const restricted = scenario === 'Restricted CLI';
                const localAccount = scenario === 'same Account' || changesAccount || unregistered || restricted ? accountA : accountB;
                const credentials = await signInTerminal(localAccount, unregistered ? 'unregistered' : restricted ? 'restricted' : 'full');
                const replacement = changesAccount ? await signInTerminal(accountB) : null;
                if (scenario !== 'missing CLI sign-in') {
                    await writeStoredCredentialsForServerId(profile.id, credentials);
                }
                const features = { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } },
                    homeConnectionDescriptor: descriptor };
                server.get('/v1/features', async () => features);
                server.get('/v1/features/authenticated', async () => features);
                server.addHook('onResponse', async (request, reply) => {
                    if (request.url !== '/v1/auth/response') return;
                    if (reply.statusCode === 200) approvals.push(request.headers.authorization);
                    else approvalRefusals.push(reply.statusCode);
                });
                authRoutes(server);
                registerAccountEncryptionRoutes(server);
                await server.ready();
                vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
                    const request = new Request(input, init);
                    const url = new URL(request.url);
                    expect(url.origin).toBe(origin);
                    const reply = await server.inject({ method: 'GET', url: url.pathname + url.search,
                        headers: Object.fromEntries(request.headers) });
                    return Response.json(reply.json(), { status: reply.statusCode });
                });
                let enrolledAccount: string | null = null;

                ssh.localProcess.mockImplementation(async ({ args, stdinText }: { args: string[]; stdinText: string }) => {
                    expect(args.slice(0, 2)).toEqual(['auth', 'approve']);
                    if (replacement && args.includes('--public-key')) {
                        await writeStoredCredentialsForServerId(profile.id, replacement);
                    }
                    const { handleAuthApprove } = await import('./approve');
                    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(stdinText)]) as typeof process.stdin);
                    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
                    const exit = new Error('CLI exited');
                    let status = 0;
                    let diagnostic = '';
                    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
                        status = Number(code);
                        throw exit;
                    });
                    const output = captureStdout();
                    try {
                        // An older parser ignores the new switch and still requires --public-key.
                        const approveArgs = args.slice(2);
                        await handleAuthApprove(scenario === 'older CLI'
                            ? approveArgs.filter(arg => arg !== '--check-approval-account')
                            : approveArgs);
                    } catch (error) {
                        if (error !== exit) throw error;
                    } finally {
                        output.restore();
                        stdin.mockRestore();
                        exitSpy.mockRestore();
                        diagnostic = stderr.mock.calls.map(call => call.join(' ')).join('\n');
                        stderr.mockRestore();
                    }
                    diagnostics.push(diagnostic);
                    if (args.includes('--public-key')) setImmediate(guestClaim.resolve);
                    return { status, stdout: output.text(), stderr: diagnostic };
                });

                const pairing = { secretB64Url: Buffer.alloc(32, 7).toString('base64url'),
                    createdAtMs: Date.now() - 1_000, expiresAtMs: Date.now() + 60_000 };
                ssh.install.mockResolvedValue(undefined);
                ssh.command.mockImplementation(async ({ label }: { label: string }) => {
                    if (label === 'auth.status') return { ok: true, data: { authenticated: approvals.length > 0,
                        ...(approvals.length ? { credentialState: 'valid', machineRegistrationState: 'server-confirmed', machineId: 'remote-machine', accountId: enrolledAccount } : {}) } };
                    throw new Error(`Unexpected SSH command: ${label}`);
                });
                const guestClaim = Promise.withResolvers<void>();
                ssh.executor.mockReturnValue({
                    runHappierJson: async () => { throw new Error('Expected streaming SSH enrollment'); },
                    runHappierText: async (_args: readonly string[], options: { onStdoutChunk(chunk: string): void }) => {
                        const publicKey = Buffer.from(tweetnacl.box.keyPair().publicKey).toString('base64');
                        const claimSecret = Buffer.alloc(32, 13);
                        const asked = await server.inject({ method: 'POST', url: '/v1/auth/request',
                            payload: { publicKey, supportsV2: true, supportsTokenOnly: true, claimSecretHash: createHash('sha256').update(claimSecret).digest('base64url') } });
                        expect(asked.statusCode, asked.body).toBe(200);
                        const request = JSON.stringify({ kind: 'remote_home_enrollment_pairing_request', protocolVersion: 1,
                            publicKey, homeServerIdentityId, pairing, supportsTokenOnly: true, pairingRequirement: 'v3' });
                        const result = JSON.stringify({ kind: 'remote_home_enrollment_result', protocolVersion: 1,
                            success: true, homeServerIdentityId, machineId: 'remote-machine', encryptionType: encryptionMode === 'plain' ? 'tokenOnly' : 'dataKey',
                            pairingAuthentication: 'v3', remoteProfileId: 'remote-home-profile' });
                        options.onStdoutChunk(`${request}\n`);
                        await guestClaim.promise;
                        if (!approvals.length) return { status: 1, stdout: `${request}\n`, stderr: 'Simulated guest did not receive an approval' };
                        const claim = await server.inject({ method: 'POST', url: '/v1/auth/request/claim',
                            payload: { publicKey, claimSecret: claimSecret.toString('base64url') } });
                        expect(claim.statusCode, claim.body).toBe(200);
                        enrolledAccount = (await auth.verifyToken(claim.json().token))?.userId ?? null;
                        options.onStdoutChunk(`${result}\n`);
                        return { status: 0, stdout: `${request}\n${result}\n`, stderr: '' };
                    },
                });

                const authority = await auth.verifyToken(appToken);
                if (!authority) throw new Error('Expected real App sign-in');
                const taskId = 'personal-home-task-1';
                const spec = buildRemoteSshBootstrapMachineSystemTaskSpec({
                    relayUrl: origin, homeTarget: resolveHomeTargetFromDescriptor({ descriptor, authority: 'saved_profile',
                        profile: { id: profile.id, serverUrl: origin, webappUrl: origin } }),
                    sshUsername: 'dev', sshHost: 'server', sshAuth: 'agent', channel: 'stable', serviceMode: 'none',
                    ...scenario === 'terminal requester' ? {} : { expectedAccountId: authority.userId },
                });
                let specLine: string | null = JSON.stringify(spec);
                const { promise: answer, resolve: respond } = Promise.withResolvers<string>();
                const lines: string[] = [];
                let result: SystemTaskResult | undefined;
                const stderr: string[] = [];
                await runHsetupCli(['system-tasks', 'run'], {
                    taskIdFactory: () => taskId, processObject: new EventEmitter(),
                    stdin: { readAll: async () => '', readLine: async () => {
                        if (specLine === null) return await answer;
                        const line = specLine;
                        specLine = null;
                        return line;
                    } },
                    stdout: { write: line => {
                        lines.push(line);
                        const value = JSON.parse(line);
                        const event = SystemTaskEventSchema.safeParse(value);
                        if (!event.success) {
                            result = SystemTaskResultSchema.parse(value);
                            return;
                        }
                        if (event.data.type === 'prompt') {
                            respond(JSON.stringify({ approved: true }));
                        }
                    } },
                    stderr: { write: line => { stderr.push(line); } },
                });
                const output = [...lines, ...stderr, ...diagnostics, JSON.stringify(result)].join('\n');
                for (const secret of [pairing.secretB64Url, appToken, credentials.token, replacement?.token]) {
                    if (secret) expect(output.includes(secret)).toBe(false);
                }
                if (scenario === 'same Account' || scenario === 'terminal requester') {
                    expect(result, JSON.stringify({ result, diagnostics })).toMatchObject({ ok: true, data: { machineId: 'remote-machine' } });
                    expect(approvals.length).toBe(1);
                    expect(approvals[0] === `Bearer ${credentials.token}`).toBe(true);
                    expect(enrolledAccount).toBe(localAccount.id);
                } else {
                    expect(approvals).toHaveLength(0);
                    if (unregistered) expect(approvalRefusals).toEqual([403]);
                    if (restricted) expect(approvalRefusals).toEqual([]);
                    const expectedError = unregistered || restricted
                        ? { code: 'present_user_required', message: expect.stringContaining('pair it again as Full') }
                        : scenario === 'older CLI'
                            ? { code: 'ssh_approval_check_unavailable',
                                message: 'Update the Happier CLI on this computer and retry SSH setup.' }
                            : { code: scenario === 'missing CLI sign-in' ? 'ssh_approval_sign_in_required' : 'ssh_approval_account_mismatch',
                                message: 'Sign in to the Happier CLI on this computer with the same Account as the desktop App, then retry.' };
                    const startedSsh = changesAccount || unregistered;
                    expect({ result, enrolledAccount, remoteInstallations: ssh.install.mock.calls.length,
                        remoteCommands: ssh.command.mock.calls.length, hostTrustChecks: ssh.hostTrust.mock.calls.length })
                        .toMatchObject({ enrolledAccount: null, remoteInstallations: startedSsh ? 1 : 0,
                            remoteCommands: 0, hostTrustChecks: startedSsh ? 1 : 0, result: { ok: false, error: expectedError } });
                    if (unregistered || restricted) {
                        expect(output).not.toMatch(/Open the link|scan the code/i);
                    }
                    if (scenario === 'older CLI') {
                        expect(diagnostics).toContain('Missing required flag: --public-key <base64>');
                        expect(JSON.stringify({ result, lines, stderr })).not.toContain('Missing required flag');
                    }
                }
            } finally {
                restoreNetwork();
                await server.close();
                await database.close();
                await removeTempDir(homeDir);
            }
        },
    );
});
