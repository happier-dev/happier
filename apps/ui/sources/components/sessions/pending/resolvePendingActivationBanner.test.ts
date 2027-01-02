import { describe, expect, it } from 'vitest';

import { SessionFollowInputV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

import { resolvePendingActivationBanner } from './resolvePendingActivationBanner';
import { deriveManagedWakeProjection } from '@/sync/domains/pending/managedWakeProjection';
import { PendingActivationAuthorizationV1Schema, type PendingActivationAuthorizationV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { getPendingMessageVisualState, resolveSessionDeliveryFailure } from './pendingMessageVisualState';
import { t } from '@/text';
import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';

const waiting = { requestId: 'p2', requestedAt: 200, status: 'waiting' as const };
const failed = { requestId: 'p2', requestedAt: 200, status: 'failed' as const, failureCode: 'runtime_start_failed' as const };
const rows = [
    { id: '1', localId: 'p1', createdAt: 10, updatedAt: 10, text: 'one', rawRecord: {}, messageRole: 'user' as const, pendingDeliveryStatus: 'server_queued' as const, pendingRequestedAction: { v: 1 as const, kind: 'enqueue' as const } },
    { id: '2', localId: 'p2', createdAt: 20, updatedAt: 20, text: 'two', rawRecord: {}, messageRole: 'user' as const, pendingDeliveryStatus: 'server_queued' as const, pendingRequestedAction: { v: 1 as const, kind: 'send_now' as const } },
];

describe('resolvePendingActivationBanner', () => {
    it('offers no resume for a quiet Follow note, and offers it for the person’s queued message', () => {
        const note = {
            ...rows[0],
            pendingHostFollowInput: SessionFollowInputV1Schema.parse({
                v: 1, delivery: 'next_turn', event: { kind: 'finished' },
                original: { sourceSessionId: 'source', sourceTurn: { id: 'turn-first', status: 'completed' } },
            }),
        };
        const stopped = { activeAt: 100, active: false, machineReachable: true, canWrite: true };
        expect(resolvePendingActivationBanner({ ...stopped, pendingMessages: [note] })).toBeNull();
        expect(resolvePendingActivationBanner({ ...stopped, pendingMessages: [note, rows[1]] }))
            .toMatchObject({ kind: 'queued', row: { localId: 'p2' }, primaryAction: 'resume' });
    });

    it('says the failed activation cause once, for its own blocked input only; the row repeats nothing', () => {
        const session = { activeAt: 100, pendingActivationAuthorization: failed,
            pendingActivationFailureDetails: { reason: 'spawn-rejected' as const,
                spawnErrorCode: 'SPAWN_VALIDATION_FAILED' as const, runtimeReason: 'no_eligible_member' as const } };
        const row = { ...rows[1], source: 'server_pending' as const,
            pendingDeliveryStatus: 'blocked' as const, pendingDeliveryBlockedReason: 'runtime_config_blocked' as const };
        expect(getPendingMessageVisualState(row, { session })).toMatchObject({ kind: 'blocked',
            deliveryBlockedPresentation: { recovery: 'choose_account' } });
        expect(getPendingMessageVisualState(row, { session }).deliveryBlockedPresentation?.message).toBeUndefined();
        expect(resolveSessionDeliveryFailure([row], session, false)).toEqual({
            message: t('connectedServices.diagnostics.title.no_eligible_group_member'),
            detail: t('connectedServices.diagnostics.body.no_eligible_group_member'), recovery: 'choose_account' });
        for (const otherSession of [
            { ...session, pendingActivationAuthorization: waiting },
            { ...session, activeAt: 200 },
            { ...session, pendingActivationAuthorization: { ...failed, requestId: 'another-input' } },
        ]) expect(resolveSessionDeliveryFailure([row], otherSession, false)).toEqual({
            message: t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted'), recovery: null });
        expect(resolveSessionDeliveryFailure([{ ...row, pendingDeliveryBlockedReason: 'session_input_target_unavailable' }],
            session, false)).toBeNull();
    });
    it('reports the failed start even when the failed input is blocked; its copy belongs to the Session presenter', () => {
        const input = { authorization: failed, activeAt: 100, active: false, machineReachable: true, canWrite: true,
            pendingMessages: [{ ...rows[1], pendingDeliveryStatus: 'blocked' as const,
                pendingDeliveryBlockedReason: 'runtime_config_blocked' as const }] };
        expect(resolvePendingActivationBanner(input)).toMatchObject({ kind: 'failed', row: null, primaryAction: null });
        expect(resolvePendingActivationBanner(input)).not.toHaveProperty('titleKey');
        expect(resolvePendingActivationBanner({ ...input, activeAt: 200 })).toBeNull();
    });
    it('explains why a guest’s queued message waits after the computer sign-in ends', () => {
        const input = { authorization: waiting, activeAt: 100, active: false, machineReachable: true, canWrite: true,
            pendingMessages: [{ ...rows[1]!, pendingActivationHoldReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 }]
        } satisfies Parameters<typeof resolvePendingActivationBanner>[0];
        expect(resolvePendingActivationBanner(input)).toMatchObject({
            titleKey: 'errors.stoppedSessionOnOthersMachine', row: { localId: 'p2' }, primaryAction: 'resume',
        });
        expect(resolvePendingActivationBanner({ ...input, active: true })).toBeNull();
    });
    it('keeps a person-held queue behind explicit Resume, including stale waiting activation', () => {
        const input = { activeAt: 100, active: false, machineReachable: true, canWrite: true,
            pendingMessages: rows, authorization: waiting, autoResumeAdmission: 'held_by_person' as const };
        expect(resolvePendingActivationBanner(input)).toMatchObject({ kind: 'held', row: rows[0], primaryAction: 'resume' });
        expect(resolvePendingActivationBanner({ ...input, machineReachable: false }))
            .toMatchObject({ kind: 'held_offline', primaryAction: null });
        expect(resolvePendingActivationBanner({ ...input, canWrite: false })).toBeNull();
        expect(resolvePendingActivationBanner({ ...input, active: true })).toBeNull();
        expect(resolvePendingActivationBanner({ ...input, resumingAt: 300 })).toBeNull();
        expect(resolvePendingActivationBanner({ ...input, pendingMessages: [], authorization: null })).toBeNull();
        expect(resolvePendingActivationBanner({ ...input, autoResumeAdmission: 'archived' }))
            .toMatchObject({ kind: 'waiting', primaryAction: null });
    });
    it('tells an Embed\'s visitor only that their message waits, whatever else is known about the computer', () => {
        const input = { activeAt: 100, active: false, machineReachable: false, canWrite: true, authorization: failed,
            pendingMessages: [rows[0]!, { ...rows[1]!, pendingActivationHoldReason: 'waits_for_person' as const }] };
        const waits = { kind: 'waiting_for_owner', row: input.pendingMessages[1], holdReason: 'waits_for_person',
            primaryAction: null, secondaryAction: null, settingsAction: 'settings' };
        for (const canStart of [true, false]) expect(resolvePendingActivationBanner({ ...input, canStart })).toEqual(waits);
        expect(resolvePendingActivationBanner({ ...input, resumingAt: 1 })).toEqual(waits);
        expect(resolvePendingActivationBanner({ ...input, active: true, machineReachable: true })).toBeNull();
    });
    it('tells the sender that only the renter can wake the computer while the input waits', () => {
        const input = {
            activeAt: 100, active: false, machineReachable: false, canWrite: true,
            pendingMessages: [{ ...rows[1], pendingActivationHoldReason: MANAGED_RENTAL_OWNER_WAKE_REQUIRED }],
        } satisfies Parameters<typeof resolvePendingActivationBanner>[0];
        expect(resolvePendingActivationBanner(input)).toMatchObject({
            kind: 'queued_offline', row: { localId: 'p2' }, primaryAction: null,
            titleKey: 'managedWake.rentalOwnerWakeRequired', detailKey: 'session.pendingActivation.queued.title',
        });
        expect(resolvePendingActivationBanner({ ...input, viewerRentsMachine: true })).toMatchObject({
            primaryAction: null, titleKey: 'managedWake.ownRentalWakeRequired',
        });
    });
    it('keeps unknown Machine queues generic and closed until observed reachability returns', () => {
        const input = { activeAt: 100, active: false, machineReachable: null, canWrite: true, pendingMessages: rows };
        expect(resolvePendingActivationBanner(input)).toMatchObject({ kind: 'queued', primaryAction: null });
        expect(resolvePendingActivationBanner({ ...input, authorization: waiting })).toMatchObject({ kind: 'waiting', primaryAction: null });
        expect(resolvePendingActivationBanner({ ...input, authorization: failed })).toMatchObject({ kind: 'failed', primaryAction: null });
        expect(resolvePendingActivationBanner({ ...input, pendingMessages: [{ ...rows[0], pendingActivationHoldReason: 'resume_not_requested' }] }))
            .toMatchObject({ kind: 'queued', primaryAction: null });
    });
    it.each(['runtime_start_failed', 'managed_start_denied'] as const)('rearms the same failed stopped wake and gives current power refusal precedence (%s)', failureCode => {
        const authorization = PendingActivationAuthorizationV1Schema.parse({ ...failed, failureCode });
        const managed = {
            id: 'managed-a', homeId: 'home-a', creationState: 'active' as const, allocation: 'bound' as const,
            wakeOnAcceptedMessage: true,
            enrolledMachineId: 'guest-a', controller: { machineId: 'controller-a', installationId: 'installation-a' },
            observation: { observedAt: 10, availability: 'present' as const, power: 'stopped' as const, storage: 'unknown' as const },
        };
        const row = { ...rows[1], source: 'server_pending' as const };
        const managedWakeProjection = deriveManagedWakeProjection({ managed, activation: authorization, pending: row, machineReachable: false, runtimeResuming: false });
        expect(managedWakeProjection).toMatchObject({ failureCode, canRequestWake: true });
        const input = { authorization, activeAt: 100, active: false, machineReachable: false,
            canWrite: true, pendingMessages: [row], managedWakeProjection };
        expect(resolvePendingActivationBanner(input)).toMatchObject({ kind: 'queued_offline', row: { localId: 'p2' },
            primaryAction: 'process_when_online' });
        expect(resolvePendingActivationBanner({ ...input, pendingMessages: [{ ...row, pendingActivationHoldReason: 'resume_not_requested' }] }))
            .toMatchObject({ primaryAction: 'process_when_online', row: { localId: 'p2' } });
        expect(resolvePendingActivationBanner({ ...input, pendingMessages: [{ ...row, pendingActivationHoldReason: 'managed_power_required' }] }))
            .toMatchObject({ titleKey: 'managedWake.refused', primaryAction: null, holdReason: 'managed_power_required' });
        expect(resolvePendingActivationBanner({ ...input, pendingMessages: [{ ...row, pendingDeliveryStatus: 'server_delivering' }] }))
            .toMatchObject({ primaryAction: null, row: null });
    });
    it('tells a member whose access to the Team Preset ended why the message waits, and offers no start', () => {
        expect(resolvePendingActivationBanner({ activeAt: 100, active: false, machineReachable: false, canWrite: true,
            pendingMessages: [{ ...rows[0]!, pendingActivationHoldReason: 'managed_preset_access_ended' }] })).toMatchObject({
            holdReason: 'managed_preset_access_ended', titleKey: 'managedWake.presetAccessEnded',
            detailKey: 'managedWake.presetAccessEndedDetail', primaryAction: null });
    });
    it('says an accepted message is waking its sleeping computer, never just that the computer is offline', () => {
        const row = { ...rows[1]!, source: 'server_pending' as const };
        const managed = {
            id: 'managed-a', homeId: 'home-a', creationState: 'active' as const, allocation: 'bound' as const,
            wakeOnAcceptedMessage: true,
            enrolledMachineId: 'guest-a', controller: { machineId: 'controller-a', installationId: 'installation-a' },
            observation: { observedAt: 10, availability: 'present' as const, power: 'suspended' as const, storage: 'retained' as const },
        };
        const show = (authorization: PendingActivationAuthorizationV1 | null) => resolvePendingActivationBanner({
            authorization, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: [row],
            managedWakeProjection: deriveManagedWakeProjection({ managed, activation: authorization, pending: row,
                machineReachable: false, runtimeResuming: false }),
        });
        // An accepted start can go stale without a report, so the person keeps the way to ask again.
        expect(show(waiting)).toMatchObject({ kind: 'waking', row: { localId: 'p2' }, primaryAction: 'process_when_online' });
        expect(show(failed)).toMatchObject({ kind: 'queued_offline', primaryAction: 'process_when_online' });
    });
    it('lets observed awake compute retire an older power hold after Agent startup fails', () => {
        const managedWakeProjection = deriveManagedWakeProjection({
            managed: { id: 'managed-a', homeId: 'home-a', creationState: 'active', allocation: 'bound', enrolledMachineId: 'guest-a',
                wakeOnAcceptedMessage: true,
                controller: { machineId: 'controller-a', installationId: 'installation-a' },
                observation: { observedAt: 20, availability: 'present', power: 'running', storage: 'retained' } },
            activation: failed, pending: { source: 'server_pending', pendingDeliveryStatus: 'server_queued' }, machineReachable: true, runtimeResuming: false,
        });
        expect(resolvePendingActivationBanner({ authorization: failed, activeAt: 100, active: false, machineReachable: false,
            canWrite: true, pendingMessages: [{ ...rows[1], pendingActivationHoldReason: 'managed_power_required' }], managedWakeProjection,
        })).toMatchObject({ kind: 'failed', primaryAction: 'retry', managedWakeProjection: { kind: 'agentStartFailed', canRequestWake: false } });
    });
    it('uses a current authorization and its exact request row', () => {
        expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: rows })).toMatchObject({ kind: 'waiting_offline', row: { localId: 'p2' } });
        expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 200, active: false, machineReachable: false, canWrite: true, pendingMessages: rows })).toMatchObject({ kind: 'queued_offline', row: { localId: 'p1' }, primaryAction: 'process_when_online' });
    });

    it('distinguishes an offline queue without durable activation authorization', () => {
        expect(resolvePendingActivationBanner({ authorization: null, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: rows })).toMatchObject({
            kind: 'queued_offline',
            row: { localId: 'p1' },
            primaryAction: 'process_when_online',
        });
    });

    it('presents reachable waiting, failed terminal, and queue-only states without initiating work', () => {
        expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 100, active: false, machineReachable: true, canWrite: true, pendingMessages: rows })).toMatchObject({ kind: 'waiting', row: { localId: 'p2' } });
        expect(resolvePendingActivationBanner({ authorization: failed, activeAt: 100, active: false, machineReachable: true, canWrite: true, pendingMessages: rows })).toMatchObject({ kind: 'failed', row: { localId: 'p2' }, primaryAction: 'retry' });
        expect(resolvePendingActivationBanner({ authorization: failed, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: rows })).toMatchObject({ kind: 'failed', row: { localId: 'p2' }, primaryAction: 'process_when_online' });
        expect(resolvePendingActivationBanner({ authorization: null, activeAt: 100, active: false, machineReachable: true, canWrite: true, pendingMessages: [...rows].reverse() })).toMatchObject({ kind: 'queued', row: { localId: 'p1' }, primaryAction: 'resume' });
    });

    it('suppresses waiting and failed authorization while active and reachable', () => {
        expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 100, active: true, machineReachable: true, canWrite: true, pendingMessages: rows })).toBeNull();
        expect(resolvePendingActivationBanner({ authorization: failed, activeAt: 100, active: true, machineReachable: true, canWrite: true, pendingMessages: rows })).toBeNull();
    });

    it('says a waiting message needs the old terminal window closed, only while that window holds the Session', () => {
        const open = { authorization: null, activeAt: 100, active: true, machineReachable: true, canWrite: true,
            pendingMessages: rows, openInOlderTerminal: true };
        expect(resolvePendingActivationBanner(open)).toMatchObject({ kind: 'open_in_older_terminal', row: { localId: 'p1' },
            primaryAction: null, secondaryAction: null });
        expect(resolvePendingActivationBanner({ ...open, pendingMessages: [] })).toBeNull();
        expect(resolvePendingActivationBanner({ ...open, openInOlderTerminal: false })).toBeNull();
        // The window is gone, or its computer is away: the ordinary causes speak again.
        expect(resolvePendingActivationBanner({ ...open, active: false })).toMatchObject({ kind: 'queued', primaryAction: 'resume' });
        expect(resolvePendingActivationBanner({ ...open, machineReachable: false })).toMatchObject({ kind: 'queued_offline' });
    });

    it('retains waiting authorization while active but unreachable', () => {
        expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 100, active: true, machineReachable: false, canWrite: true, pendingMessages: rows })).toMatchObject({ kind: 'waiting_offline', row: { localId: 'p2' } });
    });

    it('suppresses active-online, malformed, non-user, and read-only state', () => {
        expect(resolvePendingActivationBanner({ authorization: null, activeAt: 100, active: true, machineReachable: true, canWrite: true, pendingMessages: rows })).toBeNull();
        expect(resolvePendingActivationBanner({ authorization: null, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: [{ ...rows[0], pendingRequestedActionMalformed: true }] })).toBeNull();
        expect(resolvePendingActivationBanner({ authorization: null, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: [{ ...rows[0], messageRole: 'assistant' as any }] })).toBeNull();
        expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 100, active: false, machineReachable: false, canWrite: false, pendingMessages: rows })).toBeNull();
    });

    it('hides the activation banner while the session is already resuming', () => {
        expect(resolvePendingActivationBanner({ authorization: null, activeAt: 100, active: false, machineReachable: true, canWrite: true, resumingAt: 300, pendingMessages: rows })).toBeNull();
    });

    it('does not offer Agent retry before native prerequisites or label ambiguous delivery as safely queued', () => {
        const managed = {
            id: 'managed-a', homeId: 'home-a', creationState: 'active' as const, allocation: 'bound' as const,
            wakeOnAcceptedMessage: true,
            enrolledMachineId: 'guest-a', controller: { machineId: 'controller-a', installationId: 'installation-a' },
            observation: { observedAt: 10, availability: 'present' as const, power: 'stopped' as const, storage: 'retained' as const },
        };
        const managedWakeProjection = deriveManagedWakeProjection({
            managed, activation: failed, pending: { ...rows[1], source: 'server_pending' }, machineReachable: false, runtimeResuming: false,
        });
        expect(resolvePendingActivationBanner({
            authorization: failed, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: rows,
            ...{ managedWakeProjection },
        })).toMatchObject({ kind: 'queued_offline', primaryAction: 'process_when_online' });
        const unknown = deriveManagedWakeProjection({
            managed, activation: failed, pending: { ...rows[1], source: 'server_pending', pendingDeliveryStatus: 'server_delivering' }, machineReachable: false, runtimeResuming: false,
        });
        expect(resolvePendingActivationBanner({
            authorization: failed, activeAt: 100, active: false, machineReachable: false, canWrite: true, pendingMessages: [],
            ...{ managedWakeProjection: unknown },
        })).toMatchObject({ managedWakeProjection: { kind: 'deliveryUnknown' }, primaryAction: null, secondaryAction: null });
    });
    it('keeps managed resuming and loss visible through the managed badge without a generic recovery action', () => {
        for (const kind of ['resuming', 'storageLost', 'resourceAbsent', 'unknown', 'unavailable'] as const) {
            expect(resolvePendingActivationBanner({ authorization: waiting, activeAt: 100, active: false, machineReachable: true,
                canWrite: true, resumingAt: 300, pendingMessages: rows,
                managedWakeProjection: { kind, inputCustody: 'queued', canWithdraw: true, canRetryAgentStart: false, canRequestWake: false, canResumeRuntime: false },
            })).toMatchObject({ managedWakeProjection: { kind }, primaryAction: null });
        }
    });

    describe('for a person who may write but not start the Session', () => {
        const guest = { authorization: null, activeAt: 100, active: false, machineReachable: true, canWrite: true,
            canStart: false, pendingMessages: rows };

        it('says that the message waits for the owner and offers no start', () => {
            for (const machineReachable of [true, null]) for (const authorization of [null, failed]) {
                expect(resolvePendingActivationBanner({ ...guest, machineReachable, authorization })).toEqual({
                    kind: 'waiting_for_owner', row: rows[0], primaryAction: null, secondaryAction: null, settingsAction: 'settings' });
            }
        });

        it('says what really happens once a start is on its way', () => {
            expect(resolvePendingActivationBanner({ ...guest, authorization: waiting })).toMatchObject({ kind: 'waking', primaryAction: null });
            // Without a share of the computer they neither know its name nor whether it is on.
            expect(resolvePendingActivationBanner({ ...guest, machineReachable: null, authorization: waiting })).toMatchObject({ kind: 'waiting', primaryAction: null });
            expect(resolvePendingActivationBanner({ ...guest, resumingAt: 300 })).toBeNull();
            expect(resolvePendingActivationBanner({ ...guest, active: true })).toBeNull();
            expect(resolvePendingActivationBanner({ ...guest, active: true, machineReachable: false }))
                .toMatchObject({ kind: 'queued_offline', primaryAction: null });
        });

        it('says that the computer is offline, and offers no start', () => {
            for (const authorization of [null, failed]) expect(resolvePendingActivationBanner({ ...guest, machineReachable: false, authorization }))
                .toEqual({ kind: 'queued_offline', row: rows[0], primaryAction: null, secondaryAction: null, settingsAction: 'settings' });
        });

        it('leaves a cloud computer the message wakes to its own stages, without Retry or Resume', () => {
            const projection = { inputCustody: 'queued' as const, canWithdraw: true, canRequestWake: false };
            expect(resolvePendingActivationBanner({ ...guest, authorization: waiting, managedWakeProjection: {
                ...projection, kind: 'waiting', canRetryAgentStart: false, canResumeRuntime: true },
            })).toMatchObject({ kind: 'waiting', managedWakeProjection: { kind: 'waiting' }, primaryAction: null });
            expect(resolvePendingActivationBanner({ ...guest, authorization: failed, managedWakeProjection: {
                ...projection, kind: 'agentStartFailed', canRetryAgentStart: true, canResumeRuntime: false },
            })).toMatchObject({ kind: 'failed', primaryAction: null });
        });
    });
});
