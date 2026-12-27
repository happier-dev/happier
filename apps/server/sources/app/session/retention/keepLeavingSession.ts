import { SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';

import { ManagedCreationBusyError } from '@/app/machines/managed/managedCreationBirth';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { publishCommittedUnarchive, unarchiveSessionInTx } from '@/app/session/archive/unarchiveSessionInTx';
import { prepareSessionAccountCursorLocks } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { setSessionPinsInTx } from '@/app/session/organization/organizationMutations';
import { inTx } from '@/storage/inTx';

type PinRefusal = Extract<Awaited<ReturnType<typeof setSessionPinsInTx>>[number], { error: string }>;

class RollBackKeep extends Error {
    constructor(readonly refusal: PinRefusal) {
        super(refusal.error);
    }
}

export async function keepLeavingSession(input: Readonly<{
    accountId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    targetMachineId?: string | null;
}>) {
    const { accountId, sessionId, authentication } = input;
    try {
        const kept = await inTx(async tx => {
            const unarchived = await unarchiveSessionInTx(tx, {
                sessionId,
                owner: {
                    accountId,
                    authentication,
                    apiTokenAction: { actionId: SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1, targetMachineId: input.targetMachineId },
                },
            });
            if (!unarchived.ok) return unarchived;

            const [pin] = await setSessionPinsInTx(tx, {
                accountId, sessionIds: [sessionId], request: { pinned: true }, authentication,
            });
            if (!pin) throw new Error('Keep pin admission did not settle the requested Session');
            if ('error' in pin) throw new RollBackKeep(pin);
            if (!pin.pin) throw new Error('Keep pin admission returned an empty pin');
            return { ok: true as const, pin: pin.pin, unarchived };
        }, {
            transactionClass: 'session-unarchive',
            // The complete cursor audience takes the organization writer's exclusive strength
            // before either effect reads. The later pin admission reuses that Account fence.
            prepare: () => prepareSessionAccountCursorLocks([sessionId], [accountId], { intent: 'exclusive' }),
        });
        if (!kept.ok) return kept;
        return { ok: true as const, pin: kept.pin, publication: publishCommittedUnarchive(sessionId, kept.unarchived) };
    } catch (error) {
        if (error instanceof RollBackKeep) return { ok: false as const, ...error.refusal };
        if (error instanceof ManagedCreationBusyError) return { ok: false as const, error: SESSION_MANAGED_TARGET_BUSY_CODE as typeof SESSION_MANAGED_TARGET_BUSY_CODE };
        throw error;
    }
}
