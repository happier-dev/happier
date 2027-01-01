import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { AgentStartSessionCallerV1, SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';
import { AgentStartSessionCallerV1Schema } from '@happier-dev/protocol/account/settings/admitAgentStartV1';
import { materializeActionRequestAttributionV1, sameActionRequestPersonV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { DiscussionAddressingV1Schema, type DiscussionAddressingV1 } from '@happier-dev/protocol/discussions/participants';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { materializeSessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { UsageRequestAttribution } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import type { AgentInvocationTurnAdmissionWitness } from './runtimeTurnAdmissionWitness.js';
import type { RuntimeTurnPromptMeta } from './runtimeTurnOperations.js';

export type NativeInputCorrelation = Readonly<{
    discussionAddressing?: DiscussionAddressingV1;
    workStartPlanModeUpdatedAt?: number;
    workStartPreferencesV1?: AgentInvocationTurnAdmissionWitness['workStartPreferencesV1'];
    actionRequestAttributionV1?: ActionRequestAttributionV1;
    requestLocalId?: string;
    sealedGitIdentityV1?: string;
    inputId: string;
    turnId: string;
    deliveryKind: 'newTurn' | 'steer';
    userMessageSeq: number | null;
    userMessageSeqs?: readonly number[];
    causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
    callerPermissionMode?: AgentInvocationTurnAdmissionWitness['callerPermissionMode'];
    followsSessionPolicy?: true;
    authorityInputId?: string;
    admissionAbortController?: AbortController;
    agentStartCaller?: AgentStartSessionCallerV1;
    requestAttribution?: UsageRequestAttribution;
}>;

export type NativeAgentNewTurnAdmissionWitness =
    AgentInvocationTurnAdmissionWitness;

export type NativeTurnAuthority = Readonly<{
    admitted: NativeAgentNewTurnAdmissionWitness;
    source?: NativeInputCorrelation;
    hasSteeredInput?: true;
    admittedAuthorityInputId?: string;
}>;

export function resolveNativeSteerAuthority(
    admitted: NativeAgentNewTurnAdmissionWitness | null,
    steer: Pick<NativeInputCorrelation, 'inputId' | 'causalPermissionAuthority' | 'actionRequestAttributionV1'>,
    admittedAuthorityInputId?: string,
): Readonly<{ permissionAuthority: SessionInputCausalPermissionAuthorityV1 | undefined; inputId: string }> | null {
    if (steer.actionRequestAttributionV1
        && (!admitted || !sameActionRequestPersonV1(admitted.actionRequestAttributionV1, steer.actionRequestAttributionV1))) return null;
    const turnAuthority = admitted?.causalPermissionAuthority;
    const steerAuthority = steer.causalPermissionAuthority;
    // A message added to a verification turn joins its work, so the turn keeps the Review scope it was admitted with.
    const inheritsVerification = steerAuthority !== undefined && !steerAuthority.reviewVerification
        && turnAuthority?.reviewVerification !== undefined;
    const requested = inheritsVerification
        ? { ...steerAuthority, reviewVerification: turnAuthority.reviewVerification } : steerAuthority;
    const inheritedInputId = admittedAuthorityInputId ?? admitted?.inputId ?? steer.inputId;
    if (!requested) return { permissionAuthority: turnAuthority, inputId: inheritedInputId };
    const mode = resolveEffectivePermissionMode({
        currentMode: requested.admittedPermissionCeiling,
        admittedPermissionCeiling: turnAuthority?.admittedPermissionCeiling,
    });
    if (!mode.ok || mode.effectiveMode !== requested.admittedPermissionCeiling) return null;

    const turnSource = turnAuthority?.sourceAuthority;
    const steerSource = requested.sourceAuthority;
    if (steerSource && (
        turnSource
            ? steerSource.mediatorPluginId !== turnSource.mediatorPluginId
                || steerSource.sourceRef !== turnSource.sourceRef
                || steerSource.sourceRevisionOrEpoch !== turnSource.sourceRevisionOrEpoch
                || (steerSource.remoteApprovalMaxScope !== 'off'
                    && steerSource.remoteApprovalMaxScope !== turnSource.remoteApprovalMaxScope
                    && turnSource.remoteApprovalMaxScope !== 'session')
            : steerSource.remoteApprovalMaxScope !== 'off'
    )) return null;
    const sourceAuthority = steerSource ?? turnSource;
    if (!sourceAuthority || steerSource) return { permissionAuthority: requested, inputId: inheritsVerification ? inheritedInputId : steer.inputId };
    const permissionAuthority = materializeSessionInputCausalPermissionAuthorityV1({
        ...requested,
        sourceAuthority: { ...sourceAuthority, admittedPermissionCeiling: requested.admittedPermissionCeiling },
    });
    return permissionAuthority === null ? null : { inputId: inheritedInputId, permissionAuthority };
}

export type NativeAgentNewTurnAdmissionOptions = Readonly<{
    signal: AbortSignal;
    /** Nobody sends a message for this turn now, so it brings no Git name. */
    keepsGitName?: true;
    /** Home confirmed the present Session owner or an editor who may still steer sent this Pending input. */
    verifiedPresentPendingInput?: 'owner' | 'editor';
    usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
}>;

export function copyCausalPermissionAuthorityForNativeRuntime(
    authority: SessionInputCausalPermissionAuthorityV1,
): SessionInputCausalPermissionAuthorityV1 {
    return {
        kind: 'admittedSessionInputV1',
        admittedPermissionCeiling: authority.admittedPermissionCeiling,
        ...(authority.sourceAuthority
            ? { sourceAuthority: { ...authority.sourceAuthority } }
            : {}),
    };
}

export function createNativeAgentTurnAdmissionWitness(
    correlation: NativeInputCorrelation,
): NativeAgentNewTurnAdmissionWitness {
    const causalPermissionAuthority = correlation.causalPermissionAuthority
        ? materializeSessionInputCausalPermissionAuthorityV1(
            correlation.causalPermissionAuthority,
        )
        : null;
    if (correlation.causalPermissionAuthority && !causalPermissionAuthority) {
        throw new Error(
            'Native Agent runtime delivery requires a valid causal permission authority',
        );
    }
    return Object.freeze({
        inputId: correlation.inputId,
        ...(correlation.workStartPlanModeUpdatedAt !== undefined ? { workStartPlanModeUpdatedAt: correlation.workStartPlanModeUpdatedAt } : {}),
        ...(correlation.workStartPreferencesV1 ? { workStartPreferencesV1: correlation.workStartPreferencesV1 } : {}),
        ...(correlation.requestLocalId ? { requestLocalId: correlation.requestLocalId } : {}),
        ...(correlation.discussionAddressing ? { discussionAddressing: Object.freeze({ ...correlation.discussionAddressing }) } : {}),
        ...(correlation.actionRequestAttributionV1 ? {
            actionRequestAttributionV1: materializeActionRequestAttributionV1(correlation.actionRequestAttributionV1),
        } : {}),
        ...(correlation.sealedGitIdentityV1 ? { sealedGitIdentityV1: correlation.sealedGitIdentityV1 } : {}),
        turnId: correlation.turnId,
        userMessageSeq: correlation.userMessageSeq,
        userMessageSeqs: Object.freeze([
            ...(correlation.userMessageSeqs ?? []),
        ]),
        ...(causalPermissionAuthority
            ? { causalPermissionAuthority }
            : {}),
        ...(correlation.followsSessionPolicy ? { followsSessionPolicy: true as const } : {}),
        ...(correlation.callerPermissionMode !== undefined ? { callerPermissionMode: correlation.callerPermissionMode } : {}),
        ...(correlation.agentStartCaller ? {
            agentStartCaller: Object.freeze({ ...correlation.agentStartCaller }),
        } : {}),
    });
}

export function resolveNativeInputCorrelation(
    meta: RuntimeTurnPromptMeta | undefined,
    deliveryKind: NativeInputCorrelation['deliveryKind'],
    fallbackTurnId: string,
    expectedSessionId: string,
): NativeInputCorrelation | null {
    const inputId = resolveSingleNativeInputId(meta);
    if (!inputId) return null;
    const hasCausalPermissionAuthority = meta !== undefined
        && Object.hasOwn(meta, 'causalPermissionAuthority');
    const causalPermissionAuthority = hasCausalPermissionAuthority
        ? materializeSessionInputCausalPermissionAuthorityV1(
            meta?.causalPermissionAuthority,
        )
        : null;
    if (hasCausalPermissionAuthority && causalPermissionAuthority === null) {
        throw new Error(
            'Native Agent runtime delivery requires a valid causal permission authority',
        );
    }
    const agentStartCaller = meta?.agentStartCaller === undefined
        ? undefined : AgentStartSessionCallerV1Schema.parse(meta.agentStartCaller);
    const discussionAddressing = meta?.discussionAddressing === undefined ? undefined : DiscussionAddressingV1Schema.parse(meta.discussionAddressing);
    if (discussionAddressing && discussionAddressing.participantSessionId !== expectedSessionId) {
        throw new Error('Discussion question input must belong to this receiver Session');
    }
    const actionRequestAttributionV1 = meta?.actionRequestAttributionV1
        ? materializeActionRequestAttributionV1(meta.actionRequestAttributionV1) : undefined;
    if (agentStartCaller && agentStartCaller.sessionId !== expectedSessionId) {
        throw new Error('Native Agent runtime caller facts must belong to this Session');
    }
    return Object.freeze({
        inputId,
        ...(meta?.workStartPlanModeUpdatedAt !== undefined ? { workStartPlanModeUpdatedAt: meta.workStartPlanModeUpdatedAt } : {}),
        ...(meta?.workStartPreferencesV1 ? { workStartPreferencesV1: meta.workStartPreferencesV1 } : {}),
        ...(meta?.requestLocalId ? { requestLocalId: meta.requestLocalId } : {}),
        ...(discussionAddressing ? { discussionAddressing: Object.freeze({ ...discussionAddressing }) } : {}),
        ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
        ...(meta?.sealedGitIdentityV1 ? { sealedGitIdentityV1: meta.sealedGitIdentityV1 } : {}),
        turnId: meta?.turnId || fallbackTurnId,
        deliveryKind,
        userMessageSeq: meta?.userMessageSeq ?? null,
        ...(meta?.userMessageSeqs ? { userMessageSeqs: [...meta.userMessageSeqs] } : {}),
        ...(causalPermissionAuthority
            ? { causalPermissionAuthority }
            : {}),
        ...(meta?.followsSessionPolicy ? { followsSessionPolicy: true as const } : {}),
        ...(meta?.callerPermissionMode !== undefined ? { callerPermissionMode: meta.callerPermissionMode } : {}),
        ...(agentStartCaller ? { agentStartCaller: Object.freeze(agentStartCaller) } : {}),
    });
}

export function resolveSingleNativeInputId(
    meta: RuntimeTurnPromptMeta | undefined,
): string | null {
    const suppliedIds = [
        ...(meta?.localId ? [meta.localId] : []),
        ...(meta?.localIds ?? []),
    ];
    if (suppliedIds.some((value) => readNonBlankOpaqueIdentifier(value) === null)) return null;
    const inputIds = [...new Set(suppliedIds)];
    if (inputIds.length !== 1) return null;
    const inputId = inputIds[0];
    if (!inputId) return null;
    return inputId;
}

export function parseNativeStructuredInput(
    meta: RuntimeTurnPromptMeta | undefined,
) {
    const structuredInput = meta?.structuredInput;
    return structuredInput === undefined
        ? undefined
        : AgentRuntimeJsonValueV1Schema.parse(structuredInput);
}
