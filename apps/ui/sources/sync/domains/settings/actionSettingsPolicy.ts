import { ACTION_ID_FAMILIES_V1, isCurrentUiContextActionId, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { findVoiceExecutionActionSpecByName, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

/**
 * Canonical "is this a device-inventory tool" classification, gated by the voice
 * `shareDeviceInventory` privacy toggle. Derived directly from the protocol-owned
 * inventory action family so the set is a single source of truth: every tool that
 * enumerates device inventory — recent paths, machines, servers, AND the agent
 * backend/model and review-engine inventory tools — is classified here. Hand-maintaining
 * a divergent subset previously let `agents.backends.list` / `agents.models.list` /
 * `review.engines.list` leak inventory when `shareDeviceInventory` was off (FIND-018).
 */
const INVENTORY_PRIVACY_ACTION_IDS: ReadonlySet<ActionId> = new Set<ActionId>(
    ACTION_ID_FAMILIES_V1.inventory as readonly ActionId[],
);

const RECENT_MESSAGES_PRIVACY_ACTION_IDS: ReadonlySet<ActionId> = new Set<ActionId>([
    'session.transcript.get',
    'session.messages.recent.get',
    'memory.get_window',
]);

export function isCurrentUiContextPrivacyAction(actionId: string, spec: ActionSpec | undefined): boolean {
    return isCurrentUiContextActionId(actionId) || spec?.bindings?.voiceActionById === 'current_ui';
}

export function isInventoryPrivacyAction(actionId: ActionId): boolean {
    return INVENTORY_PRIVACY_ACTION_IDS.has(actionId);
}

export function isInventoryPrivacyVoiceToolName(toolName: string): boolean {
    const actionId = findVoiceExecutionActionSpecByName(toolName)?.id as ActionId | undefined;
    return actionId ? isInventoryPrivacyAction(actionId) : false;
}

export function isRecentMessagesPrivacyVoiceToolName(toolName: string): boolean {
    const actionId = findVoiceExecutionActionSpecByName(toolName)?.id as ActionId | undefined;
    return actionId ? RECENT_MESSAGES_PRIVACY_ACTION_IDS.has(actionId) : false;
}
