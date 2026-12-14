import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WORKFLOW_AUTHORING_ACTION_ID } from '@happier-dev/protocol/actions/workflowAuthoringActionIds';
import { AutomationTriggerDefinitionInputSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { PULL_REQUEST_REVIEW_SOURCE_EVENT_V1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { useWorkflowSentenceDraft } from './useWorkflowSentenceDraft';

afterEach(async () => {
    await standardCleanup();
});

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'server-pr-binding', accountId: 'account-pr-binding' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};

const prReviewStep: WorkflowActionLeafV1 = {
    kind: 'action',
    id: 'notify-pr',
    name: 'Notify about pull request',
    actionId: 'notifications.notify_me',
    input: {
        message: {
            kind: 'trigger_event',
            event: PULL_REQUEST_REVIEW_SOURCE_EVENT_V1,
            path: ['title'],
        },
    },
};

it('rebinds PULL_REQUEST_REVIEW_SOURCE_EVENT_V1 references when draftEdit selects a pluginEvent trigger', async () => {
    const hook = await renderHook(() => useWorkflowSentenceDraft({
        name: 'Review pull request',
        step: prReviewStep,
    }, lifetime));

    const initialSnapshot = hook.getCurrent().draftActions.getSnapshot();
    if (!initialSnapshot) throw new Error('Expected mounted draft snapshot');

    const selectedEventRef = { pluginId: 'acme.github', localId: 'pull-request-opened' } as const;
    const pluginEventTrigger = AutomationTriggerDefinitionInputSchema.parse({
        kind: 'pluginEvent',
        enabled: true,
        eventRef: selectedEventRef,
        sourceInstanceId: 'github-main',
        sourceContractVersion: 1,
        sourceConfig: {},
        displayLabel: 'When a pull request opens',
        filter: null,
        maximumObservationAgeMs: null,
        observationTransport: {
            kind: 'checkpointedPull',
            watcherMaterializationRef: {
                machineId: 'machine-a',
                pluginId: 'acme.github',
                materializationId: 'mat-pr-1',
            },
        },
    });
    const draftActions = hook.getCurrent().draftActions;
    let outcome: Awaited<ReturnType<typeof draftActions.execute>> | undefined;
    await act(async () => {
        outcome = await draftActions.execute(
            WORKFLOW_AUTHORING_ACTION_ID.draftEdit,
            {
                scope: lifetime.scope,
                draftId: initialSnapshot.draftId,
                expectedDraftRevision: initialSnapshot.draftRevision,
                ops: [],
                settings: {
                    triggers: {
                        ...initialSnapshot.settings.triggers,
                        rows: [{
                            identity: { clientId: 'trg-pr-1' },
                            enabled: true,
                            trigger: pluginEventTrigger,
                        }],
                    },
                },
            },
        );
    });

    expect(outcome).toMatchObject({ status: 'applied' });
    const updatedBlock = hook.getCurrent().draftStore.get().blocks[0];
    expect(updatedBlock).toMatchObject({
        kind: 'action',
        id: 'notify-pr',
        input: {
            message: {
                kind: 'trigger_event',
                event: selectedEventRef,
                path: ['title'],
            },
        },
    });

    await act(async () => hook.getCurrent().history.undo());
    expect(hook.getCurrent().draftStore.get().blocks[0]).toMatchObject({
        input: {
            message: {
                kind: 'trigger_event',
                event: PULL_REQUEST_REVIEW_SOURCE_EVENT_V1,
                path: ['title'],
            },
        },
    });
});

it('leaves PULL_REQUEST_REVIEW_SOURCE_EVENT_V1 references untouched when draftEdit adds a non-pluginEvent trigger', async () => {
    const hook = await renderHook(() => useWorkflowSentenceDraft({
        name: 'Review pull request',
        step: prReviewStep,
    }, lifetime));

    const initialSnapshot = hook.getCurrent().draftActions.getSnapshot();
    if (!initialSnapshot) throw new Error('Expected mounted draft snapshot');

    const draftActions = hook.getCurrent().draftActions;
    let outcome: Awaited<ReturnType<typeof draftActions.execute>> | undefined;
    await act(async () => {
        outcome = await draftActions.execute(
            WORKFLOW_AUTHORING_ACTION_ID.draftEdit,
            {
                scope: lifetime.scope,
                draftId: initialSnapshot.draftId,
                expectedDraftRevision: initialSnapshot.draftRevision,
                ops: [],
                settings: {
                    triggers: {
                        ...initialSnapshot.settings.triggers,
                        rows: [{
                            identity: { clientId: 'trg-sched-1' },
                            enabled: true,
                            trigger: {
                                kind: 'schedule',
                                enabled: true,
                                schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null },
                            },
                        }],
                    },
                },
            },
        );
    });

    expect(outcome).toMatchObject({ status: 'applied' });
    expect(hook.getCurrent().draftStore.get().blocks[0]).toMatchObject({
        input: {
            message: {
                kind: 'trigger_event',
                event: PULL_REQUEST_REVIEW_SOURCE_EVENT_V1,
                path: ['title'],
            },
        },
    });
});
