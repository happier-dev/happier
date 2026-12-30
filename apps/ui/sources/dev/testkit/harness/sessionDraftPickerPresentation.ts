import * as React from 'react';
import { SESSION_AGENT_TRANSITION_ACTION_INPUT_SCHEMAS, SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/sessionAgentTransitionActionFamily';
import { SESSION_CONTINUATION_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import type { SessionAgentTransitionSelectionV1 } from '@happier-dev/protocol/sessions/agentTransition';
import { registerSessionComposerPresentationTarget, useStableComposerPresentationTarget, type ComposerPresentationTarget } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';

const inspectAction = SESSION_CONTINUATION_INSPECT_ACTION_ID_V1;
type InspectionAnswer = Extract<ReturnType<typeof SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS[typeof inspectAction]['parse']>, { status: 'batch' }>['inspections'][number];

export async function createSessionDraftPickerInspectionBoundary(params: {
    serverUrl: string;
    serverIdentityId: string;
    accountId: string;
    inspect: (selections: readonly SessionAgentTransitionSelectionV1[], signal?: AbortSignal | null) =>
        readonly InspectionAnswer[] | Promise<readonly InspectionAnswer[]>;
}) {
    const { createExternalActionAccountHttpBoundary } = await import('./externalActionAccountHttpBoundary');
    const { inspect, ...home } = params;
    return createExternalActionAccountHttpBoundary({
        ...home, machineId: 'machine-1', sessionId: 'session-1', actionId: inspectAction, tokenEpoch: 0,
        async execute(input, { signal }) {
            const request = SESSION_AGENT_TRANSITION_ACTION_INPUT_SCHEMAS[inspectAction].parse(input);
            if (!('selections' in request)) throw new Error('Expected a continuation inspection batch');
            return SESSION_AGENT_TRANSITION_ACTION_OUTPUT_SCHEMAS[inspectAction].parse({
                status: 'batch', inspections: await inspect(request.selections, signal),
            });
        },
    });
}

export function publishSessionDraftPickerMachine(
    scope: ServerAccountScope,
    row: Awaited<ReturnType<typeof createSessionDraftPickerInspectionBoundary>>['machine'],
) {
    const machine = createMachineFixture({
        id: row.id, storageMode: 'plain', dataEncryptionKey: row.dataEncryptionKey, access: row.access,
    });
    storage.getState().applyMachines([machine], false, {
        sourceServerId: scope.serverId, sourceAccountId: scope.accountId,
    });
}

/** The inspection Action resolves its Machine from the real Session record. */
export function publishSessionDraftPickerFixture(scope: ServerAccountScope, sessionId: string) {
    const session = createSessionFixture({
        id: sessionId, serverId: scope.serverId, metadata: { machineId: 'machine-1', path: '/repo', host: 'tester.local', flavor: 'claude' },
    });
    storage.setState({ sessions: { ...storage.getState().sessions, [sessionId]: session } });
    return session;
}

/** Mount the real draft Action presentation seam around an isolated picker owner. */
export function useSessionDraftPickerPresentation(
    picker: Pick<ComposerPresentationTarget, 'applyDraftAgentIntent' | 'applyDraftModelIntent'>,
    scope: ServerAccountScope | null,
    sessionId: string,
) {
    const ref = React.useMemo(() => ({ kind: 'session' as const, sessionId }), [sessionId]);
    const target = useStableComposerPresentationTarget(ref, {
        readRevision: () => 0,
        replace: (_text, revision) => revision,
        readScope: () => scope,
        applyDraftAgentIntent: picker.applyDraftAgentIntent,
        applyDraftModelIntent: picker.applyDraftModelIntent,
    });
    React.useEffect(() => scope ? registerSessionComposerPresentationTarget({ serverId: scope.serverId, sessionId }, target)
        : undefined, [scope, sessionId, target]);
}
