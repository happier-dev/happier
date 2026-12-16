import { z } from 'zod/mini';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PrivateBrokerCredentialBindingV1, PrivateBrokerCredentialEnvelopeV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { log } from '@/utils/logging/log';
import type { connectPrivateBrokerStore } from './privateBrokerStore';

export const brokerFailure = (errorCode: string) => ({ ok: false as const, error: errorCode, errorCode });
export const brokerUnavailable = () => brokerFailure('broker_operation_unavailable');
export const brokerUncertain = () => brokerFailure('broker_operation_outcome_uncertain');

type BrokerStore = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;

type CredentialBinding = NonNullable<Awaited<ReturnType<BrokerStore['read']>>>;
export async function verifyBrokerRequest(
    binding: CredentialBinding,
    input: PrivateBrokerCredentialBindingV1 & { issuedAt: number; expiresAt: number },
    signature: string,
    message: Uint8Array,
) {
    const { brokerId, homeId, accountId, tenantId, projectId, resourceId } = input;
    if (accountId !== binding.scope.accountId) return { status: 403, result: brokerFailure('broker_signer_unavailable') };
    if (input.expiresAt - input.issuedAt !== Number(binding.proof_lifetime_ms)
        || createCanonicalJsonSigningInput({ brokerId, homeId, accountId, tenantId, projectId, resourceId })
            !== createCanonicalJsonSigningInput(binding.scope)) return { status: 403, result: brokerUnavailable() };
    const signatureBytes = decodeCanonicalBase64UrlFixedLength(signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
    const signingKey = decodeCanonicalBase64UrlFixedLength(binding.signing_public_key, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
    if (!signatureBytes || !signingKey || !await verifyAccountMlDsa65(message, signatureBytes, signingKey)) {
        return { status: 403, result: brokerFailure('broker_signer_unavailable') };
    }
    const now = Date.now();
    return input.issuedAt > now || input.expiresAt <= now ? { status: 400, result: brokerUnavailable() } : null;
}

/** Consume before the effect. A lost acknowledgement and a lost result both preserve the durable consume. */
export async function runPrivateBrokerOperation<T extends z.ZodMiniType<object>>(input: Readonly<{
    store: BrokerStore;
    request: Pick<PrivateBrokerCredentialBindingV1, 'resourceId' | 'resourceRevision'> & { operationId: string };
    digest: string;
    success: T;
    standing?: Parameters<BrokerStore['consume']>[2];
    requireActiveBindingForReplay?: boolean;
    signal: AbortSignal;
    run: (envelope: PrivateBrokerCredentialEnvelopeV1 | null) => Promise<unknown>;
}>): Promise<z.output<T> | z.output<typeof ActionExecuteFailureSchema>> {
    const { store, request, digest, signal } = input;
    if (signal.aborted) return brokerUnavailable();
    const settlement = z.union([input.success, ActionExecuteFailureSchema]);
    let consumed;
    try {
        consumed = await store.consume(request, digest, input.standing);
        if (!consumed) {
            const previous = await store.readOutcome(request.operationId, input.requireActiveBindingForReplay ? request : undefined);
            if (previous?.digest !== digest) return brokerUnavailable();
            const result = settlement.safeParse(previous.result);
            return result.success ? result.data : brokerUncertain();
        }
    } catch {
        return brokerUncertain();
    }

    const raw = await input.run(consumed.envelope).catch(brokerUncertain);
    const parsed = settlement.safeParse(raw);
    const result = parsed.success ? parsed.data : brokerUncertain();
    await store.settle(request.operationId, result).catch(() => {
        log({ module: 'private-deployment-broker', level: 'error' }, 'Could not settle a consumed broker operation');
    });
    return result;
}
