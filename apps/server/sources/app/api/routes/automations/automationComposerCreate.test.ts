import fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationDefinitionCreateRequest } from '@happier-dev/protocol/automations/automationApiV3';
import { sealAutomationComposerTemplateV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { MACHINE_RESTRICTED_TRIGGER_REASON_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { COMPOSER_SESSION_START_PURPOSE_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';

import { createMachineAdmissionPersistenceBoundary } from '@/app/api/testkit/machineAdmissionPersistenceBoundary';
import { registerAutomationV3Routes } from './registerAutomationV3Routes';

const { persistence, transaction, readSnapshot } = vi.hoisted(() => ({
    persistence: { current: {} }, transaction: vi.fn(), readSnapshot: vi.fn(),
}));
vi.mock('@/storage/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/storage/db')>(),
    db: new Proxy({ $transaction: transaction }, {
        get: (target, key) => Reflect.has(target, key) ? Reflect.get(target, key) : Reflect.get(persistence.current, key),
    }),
}));
vi.mock('@/storage/prisma', async importOriginal => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    return { ...actual, withSqliteReadSnapshot: readSnapshot, getActivePrismaRuntime: () => actual.prismaRuntime };
});

describe('POST /v3/automations for scheduled composer items', () => {
    afterEach(() => {
        vi.resetAllMocks();
        vi.unstubAllEnvs();
    });

    it.each([
        { accessClass: 'restricted', status: 400 },
        { accessClass: 'full', status: 200 },
    ] as const)('returns $status when the Account schedules on its own $accessClass computer', async ({ accessClass, status }) => {
        vi.stubEnv('HAPPIER_DB_PROVIDER', 'sqlite');
        const accountId = 'account-a';
        const machineId = 'machine-a';
        const now = new Date();
        const account = {
            id: accountId, seq: 1, encryptionMode: 'plain', publicKey: null,
            contentPublicKey: null, contentPublicKeySig: null, accountScopedWriteV2At: null,
        };
        const machine = await createMachineAdmissionPersistenceBoundary(accountId).db.machine.findUnique({ where: { id: machineId } });
        if (!machine) throw new Error('Expected the Account’s Machine fixture');
        let assignments: { automationId: string; machineId: string; enabled: boolean; priority: number; updatedAt: Date }[] = [];
        const assignmentWrite = vi.fn(async ({ data }: { data: Omit<(typeof assignments)[number], 'updatedAt'>[] }) => {
            assignments = data.map(assignment => ({ ...assignment, updatedAt: now }));
            return { count: assignments.length };
        });
        const tx = {
            account: { findUnique: async () => account, update: async () => ({ seq: ++account.seq }) },
            $executeRawUnsafe: async () => 1,
            $queryRawUnsafe: async () => [{ id: accountId, seq: 2 }],
            $queryRaw: async () => [],
            accountChange: { upsert: async () => ({ hint: null }) },
            teamMembership: { findMany: async () => [] },
            automation: {
                findUnique: async () => null,
                findMany: async () => [],
                create: async ({ data }: { data: Record<string, unknown> }) => ({
                    cloudJobKind: null, ...data, createdAt: now, updatedAt: now, deletedAt: null,
                }),
            },
            automationTrigger: {
                create: async ({ data }: { data: Record<string, unknown> }) => ({ ...data, createdAt: now, updatedAt: now, deletedAt: null }),
            },
            automationAssignment: {
                findMany: async () => assignments,
                createMany: assignmentWrite,
            },
            machine: { findMany: async () => [{ ...machine, accessClass }] },
        };
        persistence.current = tx;
        transaction.mockImplementation(async (work: (persistence: typeof tx) => Promise<unknown>) => await work(tx));
        readSnapshot.mockImplementation(async (work: (persistence: typeof tx) => Promise<unknown>) => await work(tx));
        const app = fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: FastifyRequest) => {
            request.userId = accountId;
            request.authTokenKind = 'account';
            request.authAuthority = 'present_user';
        });
        registerAutomationV3Routes(app);
        const scheduledAt = now.getTime() + 60_000;
        const payload = {
            automationId: 'schedule-a',
            name: 'Scheduled item',
            enabled: true,
            purpose: COMPOSER_SESSION_START_PURPOSE_V1,
            executionRecipe: {
                v: 1, templateVersion: 1, triggerEvidence: null, target: { kind: 'composerSessionStart' },
                template: sealAutomationComposerTemplateV1({
                    composer: { kind: 'sessionStart', destination: 'newSession',
                        input: { directory: { kind: 'path', path: '/workspace' }, initialInput: { text: 'Start here' } },
                        scheduledSend: { scheduledAt, timezone: 'UTC' } },
                    encryption: { kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
                    randomBytes: length => new Uint8Array(length),
                }),
            },
            assignments: [{ machineId, enabled: true }],
            triggers: [{ triggerId: AutomationTriggerIdSchema.parse('trigger-a'), trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt } } }],
        } satisfies AutomationDefinitionCreateRequest;
        try {
            const response = await app.inject({ method: 'POST', url: '/v3/automations', payload });
            expect(response.statusCode, response.body).toBe(status);
            if (accessClass === 'restricted') {
                expect(response.json()).toEqual({ error: MACHINE_RESTRICTED_TRIGGER_REASON_V1 });
                expect(assignmentWrite).not.toHaveBeenCalled();
            } else {
                expect(response.json()).toMatchObject({
                    id: payload.automationId, executionPlacement: 'machine', assignments: [{ machineId, enabled: true }],
                });
                expect(assignments).toEqual([{ automationId: payload.automationId, machineId, enabled: true, priority: 0, updatedAt: now }]);
            }
        } finally {
            await app.close();
        }
    });
});
