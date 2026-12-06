import * as React from 'react';
import type { PluginUiNewSessionSeedV1 } from '@happier-dev/protocol/plugins/ui';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { buildNewSessionSeedRoute } from '@/components/sessions/new/newSessionSeedNavigation';
import { useSideChat, type SideChatTarget } from '@/components/sessions/sideChat/SideChatProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';

export function workflowSideChatRecord(definitionId: string): CurrentUiContextRecordRef {
    return { kind: 'workflow', id: definitionId };
}

export function useWorkflowAgentAuthoring() {
    const accountLifetime = useWorkflowAccountLifetime();
    const sideChat = useSideChat();
    return React.useCallback((seed: PluginUiNewSessionSeedV1, options?: Readonly<{
        recordRef: CurrentUiContextRecordRef;
        onCreated?: (target: SideChatTarget) => void;
    }>) => {
        const lifetime = accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime;
        if (!sideChat || !lifetime?.isCurrent()) return;
        return openSessionAuthoringSeed({
            seed, accountLifetime: lifetime, scope: lifetime.scope, isCurrent: lifetime.isCurrent,
            navigateToNewSession: entry => sideChat.openDraft(lifetime.scope, {
                ...options, params: buildNewSessionSeedRoute(entry, lifetime.scope).params,
            }),
        });
    }, [accountLifetime, sideChat]);
}
