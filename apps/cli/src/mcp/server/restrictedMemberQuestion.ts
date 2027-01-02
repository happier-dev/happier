import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import type { HappyMcpSessionClient } from '@/mcp/startHappyServer';
import type { RuntimeActionSettingsProvider } from '@/settings/actionsSettingsProvider';

export function canAskForRestrictedMember(
    client: HappyMcpSessionClient,
    surface: string,
    authorityScope: 'account' | 'session' | undefined,
): boolean {
    return surface === 'agent' && authorityScope === 'session' && !client.getAgentStartRunCaller
        && client.confirmSessionAction !== undefined && client.getSignedSession?.()?.sessionId === client.sessionId;
}

/** A signed Restricted runner can ask. Its withheld settings cannot decide the guest's choice. */
export function withRestrictedMemberQuestion(
    provider: RuntimeActionSettingsProvider,
    canAsk: () => boolean,
): RuntimeActionSettingsProvider {
    type Settings = ReturnType<RuntimeActionSettingsProvider['getActionsSettings']>;
    let previous: { base: Settings; effective: Settings } | undefined;
    return { ...provider, getActionsSettings: () => {
        const base = provider.getActionsSettings();
        if (!canAsk()) return base;
        if (previous?.base === base) return previous.effective;
        const row = base.actions[SESSION_SPAWN_NEW_ACTION_ID_V1];
        if (!row) return base;
        const effective = { ...base, actions: { ...base.actions, [SESSION_SPAWN_NEW_ACTION_ID_V1]: {
            ...row, enabled: true, disabledSurfaces: row.disabledSurfaces.filter(surface => surface !== 'agent'),
        } } };
        previous = { base, effective };
        return effective;
    } };
}
