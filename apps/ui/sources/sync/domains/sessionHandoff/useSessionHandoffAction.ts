import * as React from 'react';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionHandoffSourceMachineId } from './resolveSessionHandoffSourceMachineId';
import { resolveSessionHandoffUiAvailability } from './resolveSessionHandoffUiAvailability';
import { runSessionHandoffPickerFlow } from './runSessionHandoffPickerFlow';

/** Shared Session header, Info and Inbox entry; opens the handoff sheet directly without a blocking probe. */
export function useSessionHandoffAction(input: Readonly<{
    sessionId: string;
    session: Session | null;
    serverId: string | null;
    reachableMachineId: string | null;
    execute: Parameters<typeof runSessionHandoffPickerFlow>[0]['execute'];
    placement: Parameters<typeof runSessionHandoffPickerFlow>[0]['placement'];
}>) {
    const commandBridge = useCurrentUiContextCommandBridge();
    const handoffDecision = useFeatureDecision(input.serverId ? 'sessions.handoff' : null, {
        scopeKind: 'spawn', serverId: input.serverId,
    });
    const ownerMetadata = input.session ? readSessionOwnerMetadataView(input.session) : null;
    const sourceMachineId = React.useMemo(() => resolveSessionHandoffSourceMachineId({
        reachableMachineId: input.reachableMachineId, sessionMetadata: ownerMetadata,
    }), [input.reachableMachineId, ownerMetadata]);
    const availability = resolveSessionHandoffUiAvailability({ sessionId: input.sessionId,
        reachableMachineId: input.reachableMachineId, session: input.session,
        sessionHandoffFeatureEnabled: handoffDecision?.state === 'enabled' });
    const run = React.useCallback(async () => {
        if (!availability.available) return null;
        return runSessionHandoffPickerFlow({ execute: input.execute, sessionId: input.sessionId,
            commandBridge,
            sourceMachineId, serverId: input.serverId, placement: input.placement,
        });
    }, [commandBridge, input.execute, input.placement, input.serverId, input.sessionId, sourceMachineId, availability.available]);
    return { availability, run, sourceMachineId };
}
