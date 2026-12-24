import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { db } from '@/storage/db';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { reconcileMayExistHostedPresetOrphan } from '@/app/machines/managed/hostedMachineCleanup';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { hostedMachineProvisionerTargets } from './hostedMachineProvisionerTargets';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'c'.repeat(32)}`;

async function seedHostedManagedSandbox(input: Readonly<{
    pluginId: string;
    localId: string;
    secretValue: string;
    choices: Record<string, unknown>;
    nativeResource?: Record<string, unknown>;
    allocation?: 'bound' | 'may-exist';
}>) {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const resourceId = randomUUID();
    const presetId = randomUUID();
    const managedId = randomUUID();
    const requestId = randomUUID();
    const allocation = input.allocation ?? 'bound';

    await db.savedSecretResource.create({
        data: {
            id: resourceId,
            ownerAccountId: account.id,
            displayName: `${input.pluginId} secret`,
            kind: 'token',
            revision: 1,
            encryptionMode: 'plain',
            storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain',
                keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                contentSchema: SavedSecretResourceStoredContentV1Schema,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: `${input.pluginId} secret`,
                        kind: 'token',
                        value: input.secretValue,
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }],
                    },
                },
            }),
        },
    });

    const enrolledMachineId = allocation === 'bound' ? `mach_${randomUUID()}` : null;
    if (enrolledMachineId) {
        await db.machine.create({
            data: {
                id: enrolledMachineId,
                accountId: account.id,
                metadata: '{}',
                active: true,
                lastActiveAt: new Date(),
            },
        });
    }

    const launch = storeOpaquePresetLaunch({
        contentEncryptionMode: 'plain',
        content: {
            t: 'plain',
            v: {
                v: 1,
                name: 'Hosted Sandbox',
                hostedProviderSecretRef: { resourceId, resourceRevision: 1 },
                launch: {
                    provider: { pluginId: input.pluginId, localId: input.localId },
                    schemaVersion: 1,
                    name: 'Hosted Sandbox',
                    choices: input.choices,
                },
                ...(allocation === 'bound' && input.nativeResource ? {
                    nativeResult: {
                        kind: 'bound' as const,
                        resource: {
                            contributionRef: { pluginId: input.pluginId, localId: input.localId },
                            schemaVersion: 1 as const,
                            value: input.nativeResource,
                        },
                    },
                } : {}),
            },
        },
        recipients: [],
    });

    const row = await db.managedMachine.create({
        data: {
            id: managedId,
            homeId,
            custodianAccountId: account.id,
            admittedActionRequestId: requestId,
            admittedInput: {},
            presetId,
            presetRevision: 1,
            launch,
            allocation,
            creationState: 'active',
            bootstrapCredentialRef: { kind: 'shared_resource', resourceId, resourceRevision: 1 },
            enrolledMachineId,
            desired: 'start',
            desiredWhen: 'now',
            retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' },
            wakeOnAcceptedMessage: true,
        },
    });

    return { account, resourceId, presetId, managedId, enrolledMachineId, row };
}

// The first Home database of a file migrates its template; the cases below then only copy it.
beforeAll(async () => {
    const warm = await createLightSqliteHarness({ tempDirPrefix: 'hosted-preset-template-' });
    await warm.close();
}, 120_000);

describe('hostedPresetWorker machine-wake batching cost contract (N09)', () => {
    it('batches multiple woken machineIds into one lifecycle page query instead of M serial queries', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-sweep-cost-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const scans: string[] = [];
        const errors: unknown[] = [];
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError: error => { errors.push(error); },
        });
        const stopObserving = observeSqliteRequests({
            before: ({ model, action, args }) => {
                if (model === 'ManagedMachine' && action === 'findMany') {
                    scans.push(JSON.stringify(args));
                }
            },
        });
        try {
            await worker.settled();
            scans.length = 0;

            // Queue 3 distinct machine wake hints in the same tick before drain runs.
            emitHostedPresetWake({ kind: 'machine', machineId: 'm-1' });
            emitHostedPresetWake({ kind: 'machine', machineId: 'm-2' });
            emitHostedPresetWake({ kind: 'machine', machineId: 'm-3' });
            await worker.settled();

            expect(errors).toEqual([]);
            // BEFORE: 3 serial runHostedLifecycleSweep calls -> 3 ManagedMachine.findMany queries.
            // AFTER: 1 batched runHostedLifecycleSweep call -> 1 ManagedMachine.findMany with { in: [...] }.
            // The usage limits their Sessions wait for add one, for all of them together.
            expect(scans).toHaveLength(2);
            for (const scan of scans) for (const id of ['m-1', 'm-2', 'm-3']) expect(scan).toContain(id);
        } finally {
            stopObserving();
            await worker.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    });
});

describe('hostedPresetWorker provider capability pre-mint guard (P-SW2-SW3-HOSTED Part a)', () => {
    it('skips secret minting and SavedSecretResource reads during renew sweeps when the provisioner declares no renew action (Vercel)', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-renew-vercel-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const errors: unknown[] = [];
        const fetchSpy = vi.fn<typeof fetch>(async () => {
            throw new Error('Unexpected provider HTTP call for no-renew Vercel sandbox');
        });
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        let stopObserving: (() => void) | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.vercel',
                localId: 'sandbox',
                secretValue: JSON.stringify({ token: 'vercel-no-renew-token', teamId: 'team_1', projectId: 'prj_1' }),
                choices: { image: 'node:22', region: 'iad1', vcpus: 1, timeoutMs: 300_000, snapshotExpirationMs: 0 },
                nativeResource: {
                    name: 'happier-vercel-1',
                    projectId: 'prj_1',
                    teamId: 'team_1',
                    sessionId: 'session-1',
                },
            });

            const secretOps: string[] = [];
            stopObserving = observeSqliteRequests({
                before: ({ model, action }) => {
                    if (model === 'SavedSecretResource' || model === 'HomeAdministrationEvent') {
                        secretOps.push(`${model}.${action}`);
                    }
                },
            });

            worker = startHostedPresetWorker({
                redisEnabled: false,
                fetch: fetchSpy,
                onError: error => { errors.push(error); },
            });
            await worker.settled();

            expect(errors).toEqual([]);
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(secretOps).toEqual([]);
            expect(await db.homeAdministrationEvent.count({
                where: { action: 'hosted_worker.secret_used', targetId: seeded.account.id },
            })).toBe(0);
        } finally {
            stopObserving?.();
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    });

    it('still mints the secret and invokes renew during lifecycle sweeps when the provisioner declares actions.renew (Daytona)', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-renew-daytona-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const errors: unknown[] = [];
        const calls: Array<{ url: string; method: string | undefined; auth: string | null }> = [];
        const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
            calls.push({
                url: String(url),
                method: init?.method,
                auth: new Headers(init?.headers).get('authorization'),
            });
            return new Response(null, { status: 204 });
        });
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        let stopObserving: (() => void) | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.daytona',
                localId: 'daytona',
                secretValue: 'daytona-renew-token',
                choices: { snapshot: 'daytona-small' },
                nativeResource: {
                    sandboxId: 'sbx-daytona-1',
                    name: 'happier-daytona-1',
                    managedId: 'managed-daytona-1',
                    organizationId: 'org-1',
                    toolboxProxyUrl: 'https://proxy.app.daytona.io/toolbox',
                },
            });

            const secretOps: string[] = [];
            stopObserving = observeSqliteRequests({
                before: ({ model, action }) => {
                    if (model === 'SavedSecretResource' || model === 'HomeAdministrationEvent') {
                        secretOps.push(`${model}.${action}`);
                    }
                },
            });

            worker = startHostedPresetWorker({
                redisEnabled: false,
                fetch: fetchSpy,
                onError: error => { errors.push(error); },
            });
            await worker.settled();

            expect(errors).toEqual([]);
            expect(calls).toEqual([{
                url: 'https://app.daytona.io/api/sandbox/sbx-daytona-1/last-activity',
                method: 'POST',
                auth: 'Bearer daytona-renew-token',
            }]);
            expect(secretOps.length).toBeGreaterThan(0);
            expect(await db.homeAdministrationEvent.count({
                where: { action: 'hosted_worker.secret_used', targetId: seeded.account.id },
            })).toBe(1);
        } finally {
            stopObserving?.();
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    });

    it.each([
        { name: 'keeps an E2B computer on that has not reported any work yet', idleForMs: undefined,
            sent: [{ path: '/sandboxes/sbx-e2b-1/timeout', body: { timeout: 3600 } }] },
        { name: 'pauses an E2B computer unused for longer than its preset allows', idleForMs: 7_200_000,
            sent: [{ path: '/sandboxes/sbx-e2b-1/pause', body: undefined }] },
    ])('$name', async ({ idleForMs, sent }) => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-renew-e2b-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const errors: unknown[] = [];
        const posts: Array<{ path: string; body: unknown }> = [];
        let managedId = '';
        const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
            if (init?.method !== 'POST') return Response.json({ sandboxID: 'sbx-e2b-1', state: 'running',
                endAt: new Date(Date.now() + 3_600_000).toISOString(), metadata: { 'happier-managed-id': managedId } });
            posts.push({ path: new URL(String(url)).pathname, body: init.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : undefined });
            return new Response(null, { status: 204 });
        });
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        try {
            managedId = 'managed-e2b-1';
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.e2b', localId: 'e2b', secretValue: 'e2b-renew-token',
                choices: { templateId: 'base', timeoutSeconds: 300 },
                nativeResource: { sandboxId: 'sbx-e2b-1', managedId },
            });
            if (idleForMs !== undefined) {
                const since = new Date(Date.now() - idleForMs);
                await db.managedMachine.update({ where: { id: seeded.managedId }, data: { createdAt: since } });
                await db.machine.update({ where: { id: seeded.enrolledMachineId! }, data: { active: true, lastActiveAt: new Date(),
                    managedActivityKind: 'idle', managedActivityIdleSince: since } });
            }
            worker = startHostedPresetWorker({ redisEnabled: false, fetch: fetchSpy, onError: error => { errors.push(error); } });
            await worker.settled();
            expect(errors).toEqual([]);
            expect(posts).toEqual(sent);
        } finally {
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    });

    it('skips secret minting in reconcileMayExistHostedPresetOrphan when a provisioner declares no reconciliation action', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-orphan-no-reconcile-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const fetchSpy = vi.fn<typeof fetch>(async () => {
            throw new Error('Unexpected provider HTTP call when reconciliation is absent');
        });
        const target = hostedMachineProvisionerTargets['happier.machine.vercel/vercel'];
        const realModule = await target.load();
        const loadSpy = vi.spyOn(target, 'load').mockResolvedValue({
            ...realModule,
            PLUGIN: {
                ...realModule.PLUGIN,
                manifest: {
                    ...realModule.PLUGIN.manifest,
                    contributes: {
                        ...realModule.PLUGIN.manifest.contributes,
                        machineProvisioners: realModule.PLUGIN.manifest.contributes.machineProvisioners?.map(item => ({
                            ...item,
                            reconciliation: undefined,
                        })),
                    },
                },
            },
        });
        let stopObserving: (() => void) | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.vercel',
                localId: 'vercel',
                secretValue: JSON.stringify({ token: 'vercel-orphan-token', teamId: 'team_1', projectId: 'prj_1' }),
                choices: { image: 'node:22', region: 'iad1', vcpus: 1, timeoutMs: 300_000, snapshotExpirationMs: 0 },
                allocation: 'may-exist',
            });

            const secretOps: string[] = [];
            stopObserving = observeSqliteRequests({
                before: ({ model, action }) => {
                    if (model === 'SavedSecretResource' || model === 'HomeAdministrationEvent') {
                        secretOps.push(`${model}.${action}`);
                    }
                },
            });

            const reconciled = await reconcileMayExistHostedPresetOrphan(seeded.row, {
                signal: new AbortController().signal,
                fetch: fetchSpy,
            });

            expect(reconciled).toBe(false);
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(secretOps).toEqual([]);
            expect(await db.homeAdministrationEvent.count({
                where: { action: 'hosted_worker.secret_used', targetId: seeded.account.id },
            })).toBe(0);
        } finally {
            stopObserving?.();
            loadSpy.mockRestore();
            await harness.close();
            restoreEnv(initialEnv);
        }
    });

    it('preserves provider_unavailable refusal on lifecycle renew sweeps for unknown providers without minting secrets', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-renew-unknown-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const errors: unknown[] = [];
        const fetchSpy = vi.fn<typeof fetch>();
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        let stopObserving: (() => void) | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'example.unknown',
                localId: 'sandbox',
                secretValue: 'unknown-provider-token',
                choices: {},
                nativeResource: { sandboxId: 'sbx-unknown-1' },
            });

            const secretOps: string[] = [];
            stopObserving = observeSqliteRequests({
                before: ({ model, action }) => {
                    if (model === 'SavedSecretResource' || model === 'HomeAdministrationEvent') {
                        secretOps.push(`${model}.${action}`);
                    }
                },
            });

            worker = startHostedPresetWorker({
                redisEnabled: false,
                fetch: fetchSpy,
                onError: error => { errors.push(error); },
            });
            await worker.settled();

            expect(fetchSpy).not.toHaveBeenCalled();
            expect(secretOps).toEqual([]);
            expect(await db.homeAdministrationEvent.count({
                where: { action: 'hosted_worker.secret_used', targetId: seeded.account.id },
            })).toBe(0);
            expect(errors).toHaveLength(1);
            expect(errors[0]).toBeInstanceOf(ManagedMachineError);
            expect((errors[0] as ManagedMachineError).code).toBe('provider_unavailable');
        } finally {
            stopObserving?.();
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    });

    it('fires a pure lifecycle timer deadline without scanning AutomationRun queues', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-lifecycle-timer-cost-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const runScans: string[] = [];
        const errors: unknown[] = [];
        let stopObserving: (() => void) | undefined;
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.e2b',
                localId: 'sandbox',
                secretValue: 'e2b-secret',
                choices: { templateId: 'base', timeoutSeconds: 3600 },
                nativeResource: { sandboxId: 'e2b-timer-cut', managedId: 'managed-timer-cut' },
            });
            await db.managedMachine.update({
                where: { id: seeded.managedId },
                data: { retention: { kind: 'deadline', at: Date.now() + 120, effect: 'stop' } },
            });
            let markStopped!: () => void;
            const stopped = new Promise<void>(resolve => { markStopped = resolve; });
            worker = startHostedPresetWorker({
                serverRole: 'all',
                redisEnabled: false,
                fallbackPollMs: 60_000,
                fetch: async () => Response.json({ sandboxID: 'e2b-timer-cut', state: 'running',
                    endAt: new Date(Date.now() + 3_600_000).toISOString(), metadata: { 'happier-managed-id': 'managed-timer-cut' } }),
                stopHostedMachine: async () => { markStopped(); },
                onError: error => { errors.push(error); },
            });
            await worker.settled();

            stopObserving = observeSqliteRequests({
                before: ({ model, action, args }) => {
                    if (model === 'AutomationRun' && action === 'findMany') {
                        runScans.push(JSON.stringify(args));
                    }
                },
            });
            await stopped;
            await worker.settled();

            expect(errors).toEqual([]);
            // The stop may ask for this one computer's own Runs that still clean up, before or after this point.
            expect(runScans.filter(scan => !scan.includes(`"assignments":{"some":{"machineId":"${seeded.enrolledMachineId}"}}`))).toEqual([]);
            const updated = await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } });
            expect(updated.desired).toBe('stop');
        } finally {
            stopObserving?.();
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    }, 60_000);

    it('retries a failed orphan VM destroy (returning false) at the existing owner even after an intervening machine wake', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-orphan-retry-false-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const errors: unknown[] = [];
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.e2b',
                localId: 'sandbox',
                secretValue: 'e2b-secret',
                choices: { templateId: 'base', timeoutSeconds: 3600 },
                nativeResource: { sandboxId: 'e2b-orphan-retry-false' },
                allocation: 'bound',
            });
            // Unenrolled bound ManagedMachine whose admitted Run is terminal -> orphan reap candidate
            // with no active lifecycle deadline.
            await db.managedMachine.update({
                where: { id: seeded.managedId },
                data: { enrolledMachineId: null },
            });
            const now = new Date();
            await db.automationRun.create({
                data: {
                    id: seeded.row.admittedActionRequestId,
                    accountId: seeded.account.id,
                    originKind: 'direct',
                    automationId: null,
                    causeKind: null,
                    causeOccurredAt: null,
                    workflowAcceptedSnapshotEnvelope: '{}',
                    workflowCustodyState: 'pending',
                    state: 'failed',
                    scheduledAt: now,
                    dueAt: now,
                    finishedAt: now,
                },
            });

            let destroyCalls = 0;
            let markSecondDestroy!: () => void;
            const secondDestroy = new Promise<void>(resolve => { markSecondDestroy = resolve; });
            worker = startHostedPresetWorker({
                serverRole: 'all',
                redisEnabled: false,
                fallbackPollMs: 120,
                destroyHostedMachine: async (row) => {
                    destroyCalls += 1;
                    if (destroyCalls === 1) return false;
                    await db.managedMachine.update({
                        where: { id: row.id },
                        data: { archivedAt: new Date() },
                    });
                    markSecondDestroy();
                    return true;
                },
                onError: error => { errors.push(error); },
            });
            await worker.settled();
            expect(destroyCalls).toBeGreaterThanOrEqual(1);

            // An intervening non-lifecycle wake must never drop the pending orphan-reap retry.
            emitHostedPresetWake({ kind: 'machine', machineId: `mach_unrelated_${randomUUID()}` });
            await worker.settled();

            const retryOutcome = await Promise.race([
                secondDestroy.then(() => 'retried' as const),
                new Promise<'timed_out'>(resolve => setTimeout(() => resolve('timed_out'), 2_500)),
            ]);
            expect(retryOutcome).toBe('retried');
            await worker.settled();
            expect(destroyCalls).toBe(2);
            const archived = await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } });
            expect(archived.archivedAt).not.toBeNull();
            expect(errors).toEqual([]);
        } finally {
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    }, 60_000);

    it('retries a failed orphan VM destroy (throwing a transient error) at the existing owner on the next recovery cycle', async () => {
        const initialEnv = snapshotEnv();
        const harness = await createLightSqliteHarness({
            tempDirPrefix: 'hosted-preset-orphan-retry-throw-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
        const errors: unknown[] = [];
        let worker: ReturnType<typeof startHostedPresetWorker> | undefined;
        try {
            const seeded = await seedHostedManagedSandbox({
                pluginId: 'happier.machine.e2b',
                localId: 'sandbox',
                secretValue: 'e2b-secret',
                choices: { templateId: 'base', timeoutSeconds: 3600 },
                nativeResource: { sandboxId: 'e2b-orphan-retry-throw' },
                allocation: 'bound',
            });
            await db.managedMachine.update({
                where: { id: seeded.managedId },
                data: { enrolledMachineId: null },
            });
            const now = new Date();
            await db.automationRun.create({
                data: {
                    id: seeded.row.admittedActionRequestId,
                    accountId: seeded.account.id,
                    originKind: 'direct',
                    automationId: null,
                    causeKind: null,
                    causeOccurredAt: null,
                    workflowAcceptedSnapshotEnvelope: '{}',
                    workflowCustodyState: 'pending',
                    state: 'failed',
                    scheduledAt: now,
                    dueAt: now,
                    finishedAt: now,
                },
            });

            let destroyCalls = 0;
            let markSecondDestroy!: () => void;
            const secondDestroy = new Promise<void>(resolve => { markSecondDestroy = resolve; });
            const transientError = new Error('transient e2b destroy 503');
            worker = startHostedPresetWorker({
                serverRole: 'all',
                redisEnabled: false,
                fallbackPollMs: 80,
                destroyHostedMachine: async (row) => {
                    destroyCalls += 1;
                    if (destroyCalls === 1) throw transientError;
                    await db.managedMachine.update({
                        where: { id: row.id },
                        data: { archivedAt: new Date() },
                    });
                    markSecondDestroy();
                    return true;
                },
                onError: error => { errors.push(error); },
            });
            await worker.settled();
            expect(destroyCalls).toBeGreaterThanOrEqual(1);

            const retryOutcome = await Promise.race([
                secondDestroy.then(() => 'retried' as const),
                new Promise<'timed_out'>(resolve => setTimeout(() => resolve('timed_out'), 2_500)),
            ]);
            expect(retryOutcome).toBe('retried');
            await worker.settled();
            expect(destroyCalls).toBe(2);
            const archived = await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } });
            expect(archived.archivedAt).not.toBeNull();
            expect(errors).toEqual([transientError]);
        } finally {
            await worker?.stop();
            await harness.close();
            restoreEnv(initialEnv);
        }
    }, 60_000);
});
