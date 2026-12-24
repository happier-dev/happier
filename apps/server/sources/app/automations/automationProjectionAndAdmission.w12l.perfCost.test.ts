import { afterEach, describe, expect, it, vi } from 'vitest';

const boundary = await vi.hoisted(async () => ({
    tx: {} as Record<string, unknown>,
}));

const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});

vi.mock('@/storage/db', async (original) => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({}),
    getActivePrismaRuntime: () => ({ DbNull: null, JsonNull: null }),
}));

vi.mock('@/storage/prisma', async (original) => ({
    ...await original<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
    getActivePrismaRuntime: () => ({ DbNull: null, JsonNull: null }),
}));

const counters = vi.hoisted(() => ({
    workflowRecipeParses: 0,
    executionRecipeParses: 0,
    observationOnlyParses: 0,
    canonicalStringifies: 0,
    acquireFenceCalls: 0,
}));

vi.mock('@happier-dev/protocol/automations/automationWorkflowRecipeV2', async (original) => {
    const mod = await original<typeof import('@happier-dev/protocol/automations/automationWorkflowRecipeV2')>();
    return {
        ...mod,
        parseAutomationStoredWorkflowDefinitionRecipeV2: (...args: Parameters<typeof mod.parseAutomationStoredWorkflowDefinitionRecipeV2>) => {
            counters.workflowRecipeParses += 1;
            return mod.parseAutomationStoredWorkflowDefinitionRecipeV2(...args);
        },
        parseAutomationObservationOnlyDefinitionV1: (...args: Parameters<typeof mod.parseAutomationObservationOnlyDefinitionV1>) => {
            counters.observationOnlyParses += 1;
            return mod.parseAutomationObservationOnlyDefinitionV1(...args);
        },
    };
});

vi.mock('@happier-dev/protocol/automations/automationRunExecutionRecipeV1', async (original) => {
    const mod = await original<typeof import('@happier-dev/protocol/automations/automationRunExecutionRecipeV1')>();
    return {
        ...mod,
        parseAutomationStoredDefinitionExecutionRecipeV1: (...args: Parameters<typeof mod.parseAutomationStoredDefinitionExecutionRecipeV1>) => {
            counters.executionRecipeParses += 1;
            return mod.parseAutomationStoredDefinitionExecutionRecipeV1(...args);
        },
    };
});

vi.mock('@happier-dev/protocol/crypto/canonicalJson', async (original) => {
    const mod = await original<typeof import('@happier-dev/protocol/crypto/canonicalJson')>();
    return {
        ...mod,
        createCanonicalJsonSigningInput: (...args: Parameters<typeof mod.createCanonicalJsonSigningInput>) => {
            counters.canonicalStringifies += 1;
            return mod.createCanonicalJsonSigningInput(...args);
        },
    };
});

vi.mock('@/app/encryption/accountEncryptionTransition', async (original) => {
    const mod = await original<typeof import('@/app/encryption/accountEncryptionTransition')>();
    return {
        ...mod,
        acquireAccountEncryptionTransitionFenceInTx: async (..._args: Parameters<typeof mod.acquireAccountEncryptionTransitionFenceInTx>) => {
            counters.acquireFenceCalls += 1;
            return {
                status: 'ready' as const,
                account: {
                    id: 'acc-1',
                    currentness: { encryptionMode: 'plain' as const, publicKey: 'ab'.repeat(32), contentPublicKey: null, contentPublicKeySig: null },
                },
            };
        },
    };
});

import { serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { toAutomationDefinitionListItemApiDto } from './automationApiProjection';
import type { AutomationListItem } from './automationTypes';

afterEach(() => {
    counters.workflowRecipeParses = 0;
    counters.executionRecipeParses = 0;
    counters.observationOnlyParses = 0;
    counters.canonicalStringifies = 0;
    counters.acquireFenceCalls = 0;
});

function buildWorkflowTemplateCiphertext(): string {
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'Nightly check' } },
                    }],
                },
            },
        },
    });
    if (serialized.kind !== 'available') throw new Error('Expected valid workflow recipe');
    return serialized.serialized;
}

describe('W12-L Automations projection & batch admission cost contracts', () => {
    it('parses templateCiphertext at most once per workflow row in toAutomationDefinitionListItemApiDto without canonical re-serialization', () => {
        const now = new Date();
        const templateCiphertext = buildWorkflowTemplateCiphertext();
        counters.canonicalStringifies = 0;
        counters.workflowRecipeParses = 0;
        counters.executionRecipeParses = 0;
        counters.observationOnlyParses = 0;

        const item = {
            id: 'auto-1',
            accountId: 'acc-1',
            name: 'Nightly check',
            description: null,
            enabled: true,
            priority: null,
            maxConcurrentRuns: null,
            targetType: null,
            workflowDefinitionId: null,
            scopeSessionId: null,
            deploymentEnvironmentId: null,
            deploymentPreviewRole: null,
            managedTargetIndexed: false,
            managedTargetHomeId: null,
            managedTargetManagedId: null,
            templateVersion: 1,
            templateCiphertext,
            createdAt: now,
            updatedAt: now,
            assignments: [],
            triggers: [],
        } as unknown as AutomationListItem;

        const dto = toAutomationDefinitionListItemApiDto(
            item,
            null,
            new Map(),
            new Map(),
            { mode: 'plain', version: 1, contentKeyFingerprint: null },
        );

        expect(dto.id).toBe('auto-1');
        // Previously called workflow parse 2x, execution parse 1x, observationOnly parse 2x, plus an extra canonicalStringify + outer re-parse.
        expect(counters.workflowRecipeParses).toBe(1);
        expect(counters.executionRecipeParses).toBe(0);
        expect(counters.observationOnlyParses).toBe(0);
    });
});
