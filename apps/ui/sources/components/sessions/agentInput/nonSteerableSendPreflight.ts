import { classifyAgentSessionComposerNonSteerablePayload } from '@/agents/registry/registryUiBehavior';
import type { AgentType } from '@/sync/domains/models/modelOptions';
import type { CurrentSessionRunnerProcessIdentity } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import {
    getPermissionModeLabelForAgentType,
    getPermissionModeTitleForAgentType,
} from '@/sync/domains/permissions/permissionModeOptions';
import {
    decideSessionMessageDelivery,
    type BusySteerSendPolicy,
    type MessageSendMode,
    type NonSteerableSendPrompt,
} from '@/sync/domains/session/control/submitMode';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

import { confirmNonSteerableSend, isNonSteerableSendBlockerReason, type NonSteerableSendBlockerReason } from './confirmNonSteerableSend';

export type NonSteerableSendPlan =
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{
        kind: 'proceed';
        /** The delivery the person chose: interrupt the turn, or wait in the queue whatever the turn does meanwhile. */
        explicitMode?: Extract<MessageSendMode, 'interrupt' | 'server_pending'>;
        /** Explicit per-message choice: apply the config delta in-turn and steer (capability-gated). */
        applyConfigAndSteer?: boolean;
        /** Explicit per-message choice: steer the text only; the config stays desired-state. */
        steerWithoutConfig?: boolean;
        /**
         * Steer-without-applying rides the published (server-known) permission mode so the payload
         * carries no config delta; the desired mode applies on the next message via the normal path.
         */
        steerWithoutConfigMetaOverrides?: Readonly<Record<string, unknown>>;
    }>;

const PROCEED: NonSteerableSendPlan = { kind: 'proceed' };

export type NonSteerableSendPreflightOptions = {
    session: Session | null;
    agentId: AgentType | null;
    text: string;
    configuredMode: MessageSendMode;
    busySteerSendPolicy: BusySteerSendPolicy;
    permissionModeApplyTiming: 'current_turn' | 'next_prompt';
    nonSteerableSendPrompt: NonSteerableSendPrompt;
    forceImmediate?: boolean;
    explicitPendingIntent?: boolean;
    explicitMode?: MessageSendMode;
    structuredInputMetaOverrides?: Record<string, unknown> | null;
    agentTargetKey?: string | null;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
    nowMs?: number;
};

type NonSteerableDialogContext = Readonly<{
    reason: NonSteerableSendBlockerReason;
    preflight: ReturnType<typeof decideSessionMessageDelivery>;
}>;

function evaluateNonSteerableSendPreflight(
    opts: NonSteerableSendPreflightOptions,
): Readonly<{ kind: 'resolved'; plan: NonSteerableSendPlan }> | Readonly<{ kind: 'prompt'; context: NonSteerableDialogContext }> {
    if (
        opts.nonSteerableSendPrompt === 'off'
        || opts.forceImmediate === true
        || opts.explicitPendingIntent === true
    ) {
        return { kind: 'resolved', plan: PROCEED };
    }

    const preflight = decideSessionMessageDelivery({
        configuredMode: opts.configuredMode,
        explicitMode: opts.explicitMode,
        busySteerSendPolicy: opts.busySteerSendPolicy,
        session: opts.session,
        text: opts.text,
        permissionModeApplyTiming: opts.permissionModeApplyTiming,
        nonSteerableSendPrompt: opts.nonSteerableSendPrompt,
        providerNonSteerableReason: classifyAgentSessionComposerNonSteerablePayload({
            session: opts.session,
            agentTargetKey: opts.agentTargetKey ?? null,
            metaOverrides: opts.structuredInputMetaOverrides ?? null,
            currentRunnerProcessIdentity: opts.currentRunnerProcessIdentity ?? null,
        }),
        nowMs: opts.nowMs,
    });

    const reason = preflight.nonSteerablePayloadReason;
    if (!reason || !isNonSteerableSendBlockerReason(reason)) {
        return { kind: 'resolved', plan: PROCEED };
    }
    // The person answered this question once, in Settings.
    if (opts.nonSteerableSendPrompt === 'queue_silently') {
        return { kind: 'resolved', plan: { kind: 'proceed', explicitMode: 'server_pending' } };
    }
    return { kind: 'prompt', context: { reason, preflight } };
}

/**
 * Synchronous fast-path for G4 busy-send preflight. Returns the resolved plan immediately
 * whenever no confirmation dialog is required, or `null` when `resolveNonSteerableSendPlan`
 * must prompt the person.
 */
export function resolveNonSteerableSendPlanSync(opts: NonSteerableSendPreflightOptions): NonSteerableSendPlan | null {
    const evaluated = evaluateNonSteerableSendPreflight(opts);
    return evaluated.kind === 'resolved' ? evaluated.plan : null;
}

/**
 * G4 busy-send honesty preflight. When a send cannot steer the active turn (fresh permission-mode
 * change, special command, or provider-refused config delta), asks the user what to do via
 * `confirmNonSteerableSend` and maps the choice onto explicit submit flags. Explicit intents
 * (force-immediate, queue-to-pending) and the `off` setting skip the prompt entirely — the
 * decision layer then handles the payload with its default honest queueing.
 */
export async function resolveNonSteerableSendPlan(opts: NonSteerableSendPreflightOptions): Promise<NonSteerableSendPlan> {
    const evaluated = evaluateNonSteerableSendPreflight(opts);
    if (evaluated.kind === 'resolved') {
        return evaluated.plan;
    }
    const { reason, preflight } = evaluated.context;

    const isModeChangeBlocker = reason === 'mode_change_refused';
    const ownerMetadata = opts.session
        ? readSessionOwnerMetadataView(opts.session)
        : null;
    const desiredMode: PermissionMode | null =
        typeof opts.session?.permissionMode === 'string' && opts.session.permissionMode.length > 0
            ? opts.session.permissionMode
            : null;
    const choice = await confirmNonSteerableSend(reason, {
        offerApplyAndSteer: preflight.canApplyAndSteer,
        offerSteerWithoutApplying: preflight.canSteerWithoutApplying,
        ...(isModeChangeBlocker && desiredMode && opts.agentId
            ? {
                settingLabel: getPermissionModeTitleForAgentType(opts.agentId),
                valueLabel: getPermissionModeLabelForAgentType(opts.agentId, desiredMode),
            }
            : {}),
    });

    switch (choice) {
        case 'cancel':
            return { kind: 'cancelled' };
        case 'interrupt_and_send':
            return { kind: 'proceed', explicitMode: 'interrupt' };
        case 'apply_and_steer':
            return { kind: 'proceed', applyConfigAndSteer: true };
        case 'steer_without_applying':
            return {
                kind: 'proceed',
                steerWithoutConfig: true,
                steerWithoutConfigMetaOverrides: {
                    permissionMode:
                        typeof ownerMetadata?.permissionMode === 'string'
                            && ownerMetadata.permissionMode.length > 0
                            ? ownerMetadata.permissionMode
                            : 'default',
                },
            };
        case 'queue':
            return { kind: 'proceed', explicitMode: 'server_pending' };
    }
}
