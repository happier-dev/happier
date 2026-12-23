import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';

import type { IconName } from '@/components/ui/icons/Icon';
import { resolveHostActionIcon } from '@/sync/domains/workflows/workflowActionPresentation';
import { resolveActionTitle } from '@/text/actionTitles';

import type { AgentInputControlPlacement, AgentInputPlacementContext } from '../controls/agentInputControlTypes';

export type AgentInputActionShortcutContext = 'session' | 'newSession';

export function getAgentInputActionShortcutKey(context: AgentInputActionShortcutContext, actionId: ActionId): string {
    return `${context === 'session' ? 'session-action' : 'new-session-action'}:${actionId}`;
}

export type AgentInputActionShortcutPresentation = Readonly<{ key: string; label: string; icon: IconName }>;

export function getAgentInputActionShortcutPlacement(params: AgentInputActionShortcutPresentation): AgentInputControlPlacement {
    return { id: `shortcuts:${params.key}`, title: params.label, icon: params.icon, defaultPlacement: 'overflow' };
}

export function getAgentInputActionShortcutDefinition(context: AgentInputActionShortcutContext, actionId: ActionId): AgentInputActionShortcutPresentation {
    return {
        key: getAgentInputActionShortcutKey(context, actionId),
        label: resolveActionTitle(actionId, getActionSpec(actionId)),
        icon: resolveHostActionIcon(actionId),
    };
}

export function buildConfiguredActionShortcutPlacementDefinitions(actionIds: readonly ActionId[]): readonly Readonly<{
    controlId: 'shortcuts';
    placement: AgentInputControlPlacement;
    contexts: readonly AgentInputPlacementContext[];
}>[] {
    return actionIds.flatMap(actionId => (['session', 'newSession'] as const).map(context => ({
        controlId: 'shortcuts' as const,
        contexts: [context],
        placement: getAgentInputActionShortcutPlacement(getAgentInputActionShortcutDefinition(context, actionId)),
    })));
}
