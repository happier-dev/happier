import { z } from 'zod/mini';

import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionSendMessagePublicInputSchema } from '@happier-dev/protocol/actions/specs/session/messages';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';

import type { admitBrokerPress, readBrokerSignedPressDigest } from './privateBrokerJobs';
import { privateBrokerSessionSendAcceptedSchema, type privateBrokerSessionRequestSchema } from './privateBrokerSessionContract';
import type { connectPrivateBrokerStore } from './privateBrokerStore';
import { brokerUnavailable, runConsumedPrivateBrokerOperation } from './runPrivateBrokerOperation';

type SessionRequest = z.output<typeof privateBrokerSessionRequestSchema>;
type Store = Awaited<ReturnType<typeof connectPrivateBrokerStore>>;
type SendResult = z.output<typeof privateBrokerSessionSendAcceptedSchema> | z.output<typeof ActionExecuteFailureSchema>;

const admittedResult = { kind: 'cloud-session-send-admitted' };
const settledResult = z.union([privateBrokerSessionSendAcceptedSchema, ActionExecuteFailureSchema]);

function digestSend(homeId: string, startOperationId: string, sessionId: string, pressDigest: string, localId: string,
    message: string, pictureIds: readonly string[] | undefined,
    sessionSelection: Extract<SessionRequest, { kind: 'send' }>['sessionSelection'],
) {
    const parts = [homeId, startOperationId, sessionId, pressDigest, localId, message];
    if (pictureIds) parts.push(createCanonicalJsonSigningInput({ pictureIds }));
    if (sessionSelection) parts.push(createCanonicalJsonSigningInput({ sessionSelection }));
    return computeCanonicalDomainSeparatedDigest('happier:broker:cloud-session-send:v1', parts);
}

/** Admit the signed Send before Home queues it, then use its operation row at vendor dispatch. */
export function createPrivateBrokerCloudSend(
    store: Store,
    admitPress: (job: Extract<SessionRequest, { kind: 'admit-send' }>['job'], actionId: typeof SESSION_MESSAGE_SEND_ACTION_ID_V1, homeId: string)
        => ReturnType<typeof admitBrokerPress>,
    readPressDigest: typeof readBrokerSignedPressDigest,
    readStart: (operationId: string, sessionId: string, homeId: string)
        => Promise<{ accountId: string; entryDigest: string } | undefined>,
) {
    return {
        async admit({ job, startOperationId, sessionId }: Extract<SessionRequest, { kind: 'admit-send' }>, homeId: string) {
            const proof = job.press.request;
            const parsed = SessionSendMessagePublicInputSchema.safeParse(job.input);
            if (!parsed.success || !('message' in parsed.data) || !parsed.data.localId
                || parsed.data.sessionId !== sessionId || proof.requester.sessionId !== sessionId) return brokerUnavailable();
            const { localId, message, homePictureUploadIds, sessionSelection } = parsed.data;
            const { operationId } = proof;
            const digest = (pressDigest: string) => digestSend(homeId, startOperationId, sessionId, pressDigest, localId, message, homePictureUploadIds, sessionSelection);
            const success = (pressDigest: string) => ({ ok: true as const, result: { operationId, pressDigest, ...(sessionSelection ? { sessionSelection } : {}) } });

            const previous = await store.readOutcome(operationId);
            if (previous) {
                const pressDigest = readPressDigest(job);
                return pressDigest && previous.digest === digest(pressDigest) ? success(pressDigest) : brokerUnavailable();
            }

            const admitted = await admitPress(job, SESSION_MESSAGE_SEND_ACTION_ID_V1, homeId);
            if (!admitted.ok) return admitted;
            const retained = await readStart(startOperationId, sessionId, homeId);
            if (!retained || proof.requester.accountId !== retained.accountId || admitted.digests.length !== 1) return brokerUnavailable();
            if (admitted.digests[0] !== retained.entryDigest) {
                const [bound] = await store.readEntries([retained.entryDigest]);
                if (!bound || bound.entry_digest !== admitted.entries[0]!.entry_digest) return brokerUnavailable();
            }

            const operationDigest = digest(admitted.digest);
            const saved = await store.consumeEntries(admitted.digests, operationId, operationDigest, { initialResult: admittedResult });
            if (!saved && (await store.readOutcome(operationId))?.digest !== operationDigest) return brokerUnavailable();
            return success(admitted.digest);
        },
        async dispatch(
            { admission, startOperationId, sessionId, localId, message, turnId, homePictureUploadIds, sessionSelection }: Extract<SessionRequest, { kind: 'send' }>,
            homeId: string,
            connection: Readonly<{ signal: AbortSignal; send(operationId: string, message: string, localId: string, turnId: string): Promise<SendResult> }> | undefined,
        ) {
            const { operationId, pressDigest } = admission;
            const digest = digestSend(homeId, startOperationId, sessionId, pressDigest, localId, message, homePictureUploadIds, sessionSelection);
            if (!connection) {
                const previous = await store.readOutcome(operationId);
                const replay = settledResult.safeParse(previous?.result);
                return previous?.digest === digest && replay.success ? replay.data : brokerUnavailable();
            }
            return runConsumedPrivateBrokerOperation({
                store, operationId, digest, signal: connection.signal, success: privateBrokerSessionSendAcceptedSchema,
                preInvocationFailure: brokerUnavailable,
                consume: () => store.claimAdmittedOperation(operationId, digest, admittedResult),
                readOutcome: () => store.readOutcome(operationId),
                run: () => connection.send(operationId, message, localId, turnId),
            });
        },
    };
}
