import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { resolveHomeTargetFromDescriptor } from '@happier-dev/cli-common/homeTarget';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { fixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createManagedMachineAcquisitionDriver, type ManagedMachineAcquisitionDriverInput } from './acquire';

const execFileAsync = promisify(execFile);

const HOME_ID = 'srv_holder_reuse';
const BASE_MACHINE = ManagedMachineFullV1Schema.parse({
    id: 'managed-holder-reuse',
    homeId: HOME_ID,
    custodianAccountId: 'owner',
    controller: { machineId: 'controller-1', installationId: 'installation-1' },
    launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Target', choices: {} },
    enrollmentIdentity: { kind: 'existingUser', role: 'adopted' },
    allocation: 'bound',
    creationState: 'active',
    resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { guest: 'occurrence-1' } },
    desired: 'start',
    desiredWhen: 'now',
    intentRevision: 3,
    retention: { kind: 'until-delete' },
    wakeOnAcceptedMessage: false,
    bootstrapInstalled: true,
});

const SYNC_WORKSPACE = {
    v: 2 as const, kind: 'managed' as const, id: 'sync-workspace', createdAtMs: 1,
    serverId: HOME_ID,
    managedId: BASE_MACHINE.id,
    controller: BASE_MACHINE.controller!,
};

function makeArtifact(contents: string) {
    return {
        bytes: Buffer.from(contents),
        sha256: createHash('sha256').update(contents).digest('hex'),
    };
}

async function createRealGuestHarness(options: Readonly<{
    workspaceAttachment?: Readonly<{ os: 'linux'; arch: 'x64' | 'arm64'; home: string }>;
}> = {}) {
    const root = await mkdtemp(join(tmpdir(), 'holder-placement-reuse-'));
    let guestHome = join(root, 'guest');
    await mkdir(guestHome);
    const bootIdPath = join(root, 'boot-id');
    await writeFile(bootIdPath, '11223344-1122-1122-1122-112233445566\n');
    const bins = join(root, 'bin');
    await mkdir(bins);
    await writeFile(
        join(bins, 'id'),
        '#!/bin/sh\nif [ "$1" = "-un" ] && [ -n "$TEST_GUEST_USER" ]; then echo "$TEST_GUEST_USER"; else exec /usr/bin/id "$@"; fi\n',
        { mode: 0o755 },
    );

    let guestUser = '';
    let onNextExec: (() => void) | undefined;
    const calls: string[] = [];
    const guestCommands: string[] = [];
    const lifetimes: AbortController[] = [];

    const createLifetime = () => {
        const controller = new AbortController();
        lifetimes.push(controller);
        return controller;
    };

    onTestFinished(async () => {
        for (const controller of lifetimes) controller.abort();
        await rm(root, { recursive: true, force: true });
    });

    const createNativeFixture = () => fixture({
        credentialPurposes: [],
        streamRole: true,
        nativeCredentialService: true,
        nativeRoleResults: {
            exec: (async (body: unknown) => {
                const request = body as { argv: string[]; inputBase64?: string };
                const command = request.argv[2]!;
                guestCommands.push(command);
                const child = execFileAsync(
                    '/bin/sh',
                    ['-c', command.replaceAll('/proc/sys/kernel/random/boot_id', safeBashSingleQuote(bootIdPath))],
                    { cwd: guestHome, env: { ...process.env, HOME: guestHome, PATH: `${bins}:/usr/bin:/bin`, TEST_GUEST_USER: guestUser } },
                );
                child.child.stdin?.on('error', () => {});
                child.child.stdin?.end(request.inputBase64 ? Buffer.from(request.inputBase64, 'base64') : '');
                const result = await child.then(
                    out => ({ status: 0, stdout: out.stdout, stderr: out.stderr }),
                    (error: unknown) => {
                        if (!error || typeof error !== 'object' || !('code' in error) || typeof error.code !== 'number'
                            || !('stdout' in error) || typeof error.stdout !== 'string'
                            || !('stderr' in error) || typeof error.stderr !== 'string') {
                            throw error;
                        }
                        return { status: error.code, stdout: error.stdout, stderr: error.stderr };
                    },
                );
                return {
                    termination: { observed: { kind: 'exit' as const, exitCode: result.status }, requestedBy: { kind: 'none' as const } },
                    stdoutBase64: Buffer.from(result.stdout).toString('base64'),
                    stderrBase64: Buffer.from(result.stderr).toString('base64'),
                    stdoutTruncated: false,
                    stderrTruncated: false,
                };
            }) as never,
        },
        async onNativeRole(role, body, context) {
            calls.push(role);
            if (role === 'exec' && onNextExec) {
                const cb = onNextExec;
                onNextExec = undefined;
                cb();
                expect(context.signal?.aborted).toBe(false);
            }
            if (role === 'putFile') {
                const request = body as { guestPath: string; bytesBase64: string };
                await writeFile(request.guestPath, Buffer.from(request.bytesBase64, 'base64'));
            }
        },
    });
    let native = createNativeFixture();

    const refuse = async (): Promise<never> => { throw new Error('No credential use in this fixture'); };
    const authority = createManagedProviderOperationAuthority({
        materializationBaseDir: '.',
        purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
            store: { read: async () => ({ v: 1, bindings: [] }), update: refuse, subscribe: () => ({ dispose() {} }) },
            selectTarget: refuse,
            resolveTarget: refuse,
            materializeAccount: refuse,
            projectTargetAccounts: refuse,
            assertTargetAccountMaterializable: refuse,
        }),
        requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(),
        resolveRequestAuthHttpPort: () => 43123,
        createRedactionLease: () => ({ add() {}, close() {} }),
    });

    const baseDriverInput: Omit<ManagedMachineAcquisitionDriverInput, 'runtimeRegistry'> = {
        token: 'controller-token',
        serverUrl: 'https://home.example',
        homeId: HOME_ID,
        controller: BASE_MACHINE.controller!,
        credentials: { token: 'controller-token', encryption: null },
        managedProviderOperationAuthority: authority,
        homeTarget: resolveHomeTargetFromDescriptor({
            authority: 'current_connection',
            descriptor: {
                v: 1,
                homeServerIdentityId: HOME_ID,
                canonicalServerUrl: 'https://home.example',
                revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home.example' }],
            },
        }),
    };

    let row = ManagedMachineFullV1Schema.parse({
        ...BASE_MACHINE,
        ...(options.workspaceAttachment ? { workspaceAttachment: { ...options.workspaceAttachment, home: guestHome } } : {}),
    });
    let artifacts = {
        holder: makeArtifact('#!/bin/sh\necho holder-v1\n'),
        helper: makeArtifact('#!/bin/sh\necho helper-v1\n'),
    };
    let version = 'holder-reuse-v1';
    const placements: NonNullable<Parameters<typeof createManagedMachineAcquisitionDriver>[1]> = new Map();

    const openDriver = () => createManagedMachineAcquisitionDriver({
        ...baseDriverInput,
        runtimeRegistry: native.runtimeRegistry,
        readTargetCurrent: async (_id, requester) => ({
            machine: row,
            admitted: requester.requesterAccountId !== 'denied',
        }),
    }, placements);

    const holder = () => ({
        version,
        resolveArtifacts: async () => artifacts,
    });

    const resetCounters = () => {
        calls.length = 0;
        guestCommands.length = 0;
    };

    const countUname = () => guestCommands.filter(command => command.startsWith('uname -s')).length;
    const countSha256 = () => guestCommands.filter(command => command.includes('sha256sum')).length;
    const countPutFile = () => calls.filter(role => role === 'putFile').length;

    return {
        root,
        bootIdPath,
        calls,
        guestCommands,
        placements,
        reloadProvider: () => { native = createNativeFixture(); },
        createLifetime,
        openDriver,
        holder,
        resetCounters,
        countUname,
        countSha256,
        countPutFile,
        getRow: () => row,
        setRow: (next: typeof row) => { row = next; },
        getArtifacts: () => artifacts,
        setArtifacts: (next: typeof artifacts) => { artifacts = next; },
        setVersion: (next: string) => { version = next; },
        getGuestHome: () => guestHome,
        setGuestHome: async (next: string) => { guestHome = next; await mkdir(guestHome, { recursive: true }); },
        setGuestUser: (next: string) => { guestUser = next; },
        setOnNextExec: (cb: () => void) => { onNextExec = cb; },
    };
}

describe.skipIf(process.platform !== 'linux')('managed session holder placement reuse', () => {
    it('reuses verified placement on warm Session 2 with 0 uname and 0 sha256_files when Machine occurrence and binary digest match', async () => {
        const h = await createRealGuestHarness();
        const s1 = h.createLifetime();
        const s2 = h.createLifetime();

        const first = await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-1',
            committedSessionId: 'session-1',
            requesterAccountId: 'owner',
            lifetime: s1.signal,
            holder: h.holder(),
        });
        expect(h.countPutFile()).toBe(2);
        expect(h.countUname()).toBe(1);
        expect(h.countSha256()).toBe(2);

        h.resetCounters();
        const second = await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-2',
            committedSessionId: 'session-2',
            requesterAccountId: 'owner',
            lifetime: s2.signal,
            holder: h.holder(),
        });

        expect(second).toMatchObject({
            holderPath: first.holderPath,
            helperPath: first.helperPath,
            socketDirectory: first.socketDirectory,
            home: h.getGuestHome(),
        });
        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.countPutFile()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);
        expect(await readFile(second.holderPath)).toEqual(h.getArtifacts().holder.bytes);
        expect(await readFile(second.helperPath)).toEqual(h.getArtifacts().helper.bytes);
    });

    it('reuses verified placement on warm Session 2 with workspaceAttachment using stamp-only exec and 0 sha256_files', async () => {
        const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
        const h = await createRealGuestHarness({ workspaceAttachment: { os: 'linux', arch, home: '/placeholder' } });
        const s1 = h.createLifetime();
        const s2 = h.createLifetime();

        const first = await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-1',
            committedSessionId: 'session-1',
            requesterAccountId: 'owner',
            lifetime: s1.signal,
            holder: h.holder(),
        });
        expect(h.countUname()).toBe(0);
        expect(h.countPutFile()).toBe(2);

        h.resetCounters();
        const second = await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-2',
            committedSessionId: 'session-2',
            requesterAccountId: 'owner',
            lifetime: s2.signal,
            holder: h.holder(),
        });

        expect(second.holderPath).toBe(first.holderPath);
        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.countPutFile()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);
    });

    it.each(['resource', 'intentRevision', 'providerOccurrence'] as const)(
        're-verifies instead of reusing when Machine is replaced (%s changed)',
        async change => {
            const h = await createRealGuestHarness();
            const s1 = h.createLifetime();
            const s2 = h.createLifetime();
            const s3 = h.createLifetime();

            await h.openDriver().openSessionTarget({
                managedId: h.getRow().id,
                sessionId: 'session-1',
                committedSessionId: 'session-1',
                requesterAccountId: 'owner',
                lifetime: s1.signal,
                holder: h.holder(),
            });

            if (change === 'resource') {
                h.setRow({ ...h.getRow(), resource: { ...h.getRow().resource!, value: { guest: 'occurrence-2' } } });
            } else if (change === 'intentRevision') {
                h.setRow({ ...h.getRow(), intentRevision: h.getRow().intentRevision + 1 });
            } else {
                h.reloadProvider();
            }

            h.resetCounters();
            await h.openDriver().openSessionTarget({
                managedId: h.getRow().id,
                sessionId: 'session-2',
                committedSessionId: 'session-2',
                requesterAccountId: 'owner',
                lifetime: s2.signal,
                holder: h.holder(),
            });

            expect(h.countUname()).toBe(1);
            expect(h.countSha256()).toBe(1);
            expect(h.countPutFile()).toBe(0);

            // Aborting the replaced occurrence's old Session must not evict the new occurrence's placement.
            s1.abort();
            h.resetCounters();
            await h.openDriver().openSessionTarget({
                managedId: h.getRow().id,
                sessionId: 'session-3',
                committedSessionId: 'session-3',
                requesterAccountId: 'owner',
                lifetime: s3.signal,
                holder: h.holder(),
            });

            expect(h.countUname()).toBe(0);
            expect(h.countSha256()).toBe(0);
            expect(h.calls).toEqual(['bootstrap', 'exec']);
        },
    );

    it('re-verifies after Machine reboot (boot_id changed) and records the new boot occurrence for subsequent reuse', async () => {
        const h = await createRealGuestHarness();
        const s1 = h.createLifetime();
        const s2 = h.createLifetime();
        const s3 = h.createLifetime();

        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-1',
            committedSessionId: 'session-1',
            requesterAccountId: 'owner',
            lifetime: s1.signal,
            holder: h.holder(),
        });

        await writeFile(h.bootIdPath, 'aabbccdd-aabb-aabb-aabb-aabbccddeeff\n');
        h.resetCounters();
        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-2',
            committedSessionId: 'session-2',
            requesterAccountId: 'owner',
            lifetime: s2.signal,
            holder: h.holder(),
        });

        expect(h.countUname()).toBe(1);
        expect(h.countSha256()).toBe(1);
        expect(h.countPutFile()).toBe(0);

        // Next Session on the new boot occurrence reuses the refreshed stamp (even after old s1 aborts).
        s1.abort();
        h.resetCounters();
        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-3',
            committedSessionId: 'session-3',
            requesterAccountId: 'owner',
            lifetime: s3.signal,
            holder: h.holder(),
        });

        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);
    });

    it('re-stages and re-verifies when Machine reboot wipes ephemeral guest holder files', async () => {
        const h = await createRealGuestHarness();
        const s1 = h.createLifetime();
        const s2 = h.createLifetime();

        const first = await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-1',
            committedSessionId: 'session-1',
            requesterAccountId: 'owner',
            lifetime: s1.signal,
            holder: h.holder(),
        });

        await writeFile(h.bootIdPath, 'ffffffff-1111-2222-3333-444444444444\n');
        await unlink(first.holderPath);
        h.resetCounters();
        const second = await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-2',
            committedSessionId: 'session-2',
            requesterAccountId: 'owner',
            lifetime: s2.signal,
            holder: h.holder(),
        });

        expect(h.countUname()).toBe(1);
        expect(h.countSha256()).toBe(2);
        expect(h.countPutFile()).toBe(1);
        expect(await readFile(second.holderPath)).toEqual(h.getArtifacts().holder.bytes);
    });

    it.each(['holder digest', 'helper digest', 'version', 'tampered guest file'] as const)(
        're-verifies and re-stages when %s changes, then reuses the newly verified digest',
        async change => {
            const h = await createRealGuestHarness();
            const s1 = h.createLifetime();
            const s2 = h.createLifetime();
            const s3 = h.createLifetime();

            const first = await h.openDriver().openSessionTarget({
                managedId: h.getRow().id,
                sessionId: 'session-1',
                committedSessionId: 'session-1',
                requesterAccountId: 'owner',
                lifetime: s1.signal,
                holder: h.holder(),
            });

            if (change === 'holder digest') {
                h.setArtifacts({ ...h.getArtifacts(), holder: makeArtifact('#!/bin/sh\necho holder-v2\n') });
            } else if (change === 'helper digest') {
                h.setArtifacts({ ...h.getArtifacts(), helper: makeArtifact('#!/bin/sh\necho helper-v2\n') });
            } else if (change === 'version') {
                h.setVersion('holder-reuse-v2');
            } else {
                await writeFile(first.holderPath, Buffer.from('#!/bin/sh\necho tampered\n'));
            }

            h.resetCounters();
            const second = await h.openDriver().openSessionTarget({
                managedId: h.getRow().id,
                sessionId: 'session-2',
                committedSessionId: 'session-2',
                requesterAccountId: 'owner',
                lifetime: s2.signal,
                holder: h.holder(),
            });

            expect(h.countUname()).toBe(1);
            expect(h.countSha256()).toBe(2);
            expect(h.countPutFile()).toBe(change === 'version' ? 2 : 1);
            expect(await readFile(second.holderPath)).toEqual(h.getArtifacts().holder.bytes);
            expect(await readFile(second.helperPath)).toEqual(h.getArtifacts().helper.bytes);

            h.resetCounters();
            await h.openDriver().openSessionTarget({
                managedId: h.getRow().id,
                sessionId: 'session-3',
                committedSessionId: 'session-3',
                requesterAccountId: 'owner',
                lifetime: s3.signal,
                holder: h.holder(),
            });

            expect(h.countUname()).toBe(0);
            expect(h.countSha256()).toBe(0);
            expect(h.calls).toEqual(['bootstrap', 'exec']);
        },
    );

    it('preserves placement across overlapping Session and Sync lifetimes and evicts cleanly when the last lease ends', async () => {
        const h = await createRealGuestHarness();
        const s1 = h.createLifetime();
        const s2 = h.createLifetime();
        const sync = h.createLifetime();
        const s3 = h.createLifetime();
        const s4 = h.createLifetime();

        // Session 1 populates placement.
        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-1',
            committedSessionId: 'session-1',
            requesterAccountId: 'owner',
            lifetime: s1.signal,
            holder: h.holder(),
        });

        // Session 2 reuses while Session 1 is active; abort Session 1 mid-exec to verify handoff.
        h.resetCounters();
        h.setOnNextExec(() => s1.abort());
        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-2',
            committedSessionId: 'session-2',
            requesterAccountId: 'owner',
            lifetime: s2.signal,
            holder: h.holder(),
        });
        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);

        // Session 1 already aborted, yet Sync still hits because Session 2 retained an active lease.
        h.resetCounters();
        await h.openDriver().openWorkspaceSyncTarget({
            managedId: h.getRow().id,
            relationshipId: 'sync-1',
            requesterAccountId: 'owner',
            workspace: { ...SYNC_WORKSPACE, rootPath: join(h.getGuestHome(), 'workspace') },
            lifetime: sync.signal,
            holder: h.holder(),
        });
        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);

        // Aborting Session 2 while Sync is still active must NOT evict the placement for Session 3.
        s2.abort();
        h.resetCounters();
        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-3',
            committedSessionId: 'session-3',
            requesterAccountId: 'owner',
            lifetime: s3.signal,
            holder: h.holder(),
        });
        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);

        // Aborting Session 3 first while Sync is still live leaves Sync's lease intact;
        // once Sync ALSO aborts (0 active leases left), placement is evicted and Session 4 re-verifies.
        s3.abort();
        expect(h.placements.size).toBe(1);
        sync.abort();
        expect(h.placements.size).toBe(0);

        h.resetCounters();
        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-4',
            committedSessionId: 'session-4',
            requesterAccountId: 'owner',
            lifetime: s4.signal,
            holder: h.holder(),
        });
        expect(h.countUname()).toBe(1);
        expect(h.countSha256()).toBe(1);
        expect(h.countPutFile()).toBe(0);
    });

    it('reuses placement when Sync opens first and enforces admission before reading cached placement', async () => {
        const h = await createRealGuestHarness();
        const sync = h.createLifetime();
        const s1 = h.createLifetime();
        const denied = h.createLifetime();

        await h.openDriver().openWorkspaceSyncTarget({
            managedId: h.getRow().id,
            relationshipId: 'sync-first',
            requesterAccountId: 'owner',
            workspace: { ...SYNC_WORKSPACE, rootPath: join(h.getGuestHome(), 'workspace') },
            lifetime: sync.signal,
            holder: h.holder(),
        });
        expect(h.countPutFile()).toBe(2);

        h.resetCounters();
        await expect(h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'denied-session',
            committedSessionId: 'denied-session',
            requesterAccountId: 'denied',
            lifetime: denied.signal,
            holder: h.holder(),
        })).rejects.toMatchObject({ code: 'managed_target_access_unavailable' });
        expect(h.calls).toEqual([]);

        await h.openDriver().openSessionTarget({
            managedId: h.getRow().id,
            sessionId: 'session-after-sync',
            committedSessionId: 'session-after-sync',
            requesterAccountId: 'owner',
            lifetime: s1.signal,
            holder: h.holder(),
        });
        expect(h.countUname()).toBe(0);
        expect(h.countSha256()).toBe(0);
        expect(h.calls).toEqual(['bootstrap', 'exec']);
    });
});
