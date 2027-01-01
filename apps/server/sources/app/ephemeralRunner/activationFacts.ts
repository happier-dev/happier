import { isStoredJsonContentEnvelopeModeCompatible } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import type { RunnerEndpointFactsV1 } from '@happier-dev/protocol/ephemeralRunner/endpoint';
import { verifyRunnerEndpointFactsV1 } from '@happier-dev/protocol/ephemeralRunner/runnerStatements';
import { acquireAccountSessionOwnerMetadataFenceInTx, AccountSessionOwnerMetadataFenceAccountNotFoundError } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { inTx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { publishRunnerActivationChangedInTx } from './activationChanges';
import { readRunnerCreatorCurrentnessInTx, reconcileRunnerActivationCurrentnessInTx } from './activationCurrentness';
import { RUNNER_ACTIVATION_BINDING_SELECT, runnerActivationBinding } from './activationService';
import { acquireRunnerActivationLockInTx } from './activationLock';

const RUNNER_ACTIVATION_FACTS_SELECT = {
    ...RUNNER_ACTIVATION_BINDING_SELECT,
    state: true,
    closeReason: true,
    claim: true,
    endpointFacts: true,
    review: true,
} as const;

export type StoreRunnerEndpointFactsResult =
    | Readonly<{ status: 'stored'; endpointFacts: RunnerEndpointFactsV1 }>
    | Readonly<{ status: 'unavailable' | 'content_mode_mismatch' | 'conflict' }>;

/** The claimed installation publishes exact signed facts under admission and the activation lock. */
export async function storeRunnerEndpointFacts(
    params: Readonly<{ activationId: string; endpointFacts: unknown }>,
    options: Readonly<{ homeServerIdentityId: string }>,
): Promise<StoreRunnerEndpointFactsResult> {
    const preflight = await db.ephemeralRunnerActivation.findUnique({ where: { id: params.activationId }, select: { ...RUNNER_ACTIVATION_BINDING_SELECT, claim: true } });
    if (!preflight || preflight.homeServerIdentityId !== options.homeServerIdentityId
        || !verifyRunnerEndpointFactsV1({ endpointFacts: params.endpointFacts, claim: preflight.claim, expectedBinding: runnerActivationBinding(preflight) })) {
        return { status: 'unavailable' };
    }
    return await inTx(async (tx): Promise<StoreRunnerEndpointFactsResult> => {
        const initial = await tx.ephemeralRunnerActivation.findUnique({ where: { id: params.activationId }, select: { creatorAccountId: true } });
        if (!initial) return { status: 'unavailable' };
        try {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, initial.creatorAccountId, "content");
        } catch (error) {
            if (error instanceof AccountSessionOwnerMetadataFenceAccountNotFoundError) return { status: 'unavailable' };
            throw error;
        }
        await acquireRunnerActivationLockInTx(tx, params.activationId);
        const row = await tx.ephemeralRunnerActivation.findUnique({
            where: { id: params.activationId },
            select: RUNNER_ACTIVATION_FACTS_SELECT,
        });
        if (!row || row.homeServerIdentityId !== options.homeServerIdentityId
            || (row.state !== 'claimed' && row.state !== 'consented')) return { status: 'unavailable' };
        const facts = verifyRunnerEndpointFactsV1({ endpointFacts: params.endpointFacts, claim: row.claim, expectedBinding: runnerActivationBinding(row) });
        if (!facts) return { status: 'unavailable' };
        const current = await readRunnerCreatorCurrentnessInTx(tx, row.creatorAccountId);
        if ((await reconcileRunnerActivationCurrentnessInTx(tx, row, current)).state === 'closed' || current.status !== 'ready') return { status: 'unavailable' };
        if (!isStoredJsonContentEnvelopeModeCompatible(current.endpointFactsRecipient.mode, facts.payload.content)) return { status: 'content_mode_mismatch' };
        if (row.endpointFacts !== null && pluginJsonValuesEqual(row.endpointFacts, facts)) return { status: 'stored', endpointFacts: facts };
        if (row.state !== 'claimed' || row.review !== null) return { status: 'conflict' };
        await tx.ephemeralRunnerActivation.update({ where: { id: row.id }, data: { endpointFacts: facts }, select: { id: true } });
        await publishRunnerActivationChangedInTx(tx, { creatorAccountId: row.creatorAccountId });
        return { status: 'stored', endpointFacts: facts };
    });
}
