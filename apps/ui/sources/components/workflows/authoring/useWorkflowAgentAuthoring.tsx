import * as React from 'react';
import type { PluginUiNewSessionSeedV1 } from '@happier-dev/protocol/plugins/ui';
import type { CurrentUiContextRecordRef } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { openSideChatSeed } from '@/components/sessions/sideChat/openSideChatSeed';
import { useSideChat, type SideChatTarget } from '@/components/sessions/sideChat/SideChatProvider';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import type { SessionAuthoringOpenOutcome } from '@/sync/ops/actions/sessionAuthoringActions';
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
        return openSideChatSeed<SessionAuthoringOpenOutcome>({
            sideChat, ...options, sourceId: 'workflow-editor', seed, scope: lifetime.scope, isCurrent: lifetime.isCurrent,
            resumed: draftId => ({ kind: 'opened', draftId, destination: 'newSession' }),
            openSeed: presentation => openSessionAuthoringSeed({
                ...presentation, seed, accountLifetime: lifetime, scope: lifetime.scope, isCurrent: lifetime.isCurrent,
            }),
        });
    }, [accountLifetime, sideChat]);
}
