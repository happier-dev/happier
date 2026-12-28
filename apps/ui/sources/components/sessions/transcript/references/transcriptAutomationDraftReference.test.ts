import { createElement, Fragment } from 'react';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { act, createSessionFixture, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { TranscriptToolResultCard } from './TranscriptToolResultCard';

const actionId = 'workflow.trigger.add';
const tool = createToolCallMessageFixture().tool;
const automationId = 'ci-automation';
const triggerId = 'ci-weekday-trigger';
const set = {
    automationId, revision: 7, name: 'Check CI', enabled: true, health: 'available',
    triggers: [{
        id: triggerId, revision: 2, kind: 'schedule', enabled: false, createdAt: 10, updatedAt: 20,
        nextRunAt: null, triggerDefinitionEnvelope: null,
        schedule: { kind: 'cron', scheduleExpr: '0 9 * * 1-5', everyMs: null, timezone: 'Europe/Amsterdam' },
    }],
};

function completed(result: unknown, generic = false) {
    return {
        ...tool,
        name: generic ? 'mcp__happier__action_execute' : `mcp__happier__${getActionSpec(actionId).bindings?.mcpToolName}`,
        input: generic ? { actionId, input: {} } : {},
        state: 'completed' as const,
        result,
    };
}

const initialStorage = storage.getState();
let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => {
    standardCleanup();
    setScreenSharingPrivacyActive(false);
    await home?.dispose();
    home = undefined;
    storage.setState(initialStorage, true);
});

describe('transcript Automation drafts', () => {
    it('hides the addressed Session title during recording while keeping the trigger destination', async () => {
        home = await createPlainArtifactHomeFixture('https://automation-receipt.example.test');
        const targetHome = home.home.id;
        const privateName = 'Unpublished review';
        const visibleName = 'Visible review';
        storage.getState().applySessions([
            createSessionFixture({ id: 'hidden-session', serverId: targetHome, metadata: { name: privateName, path: '/private', host: 'test' } }),
            createSessionFixture({ id: 'visible-session', serverId: targetHome, metadata: { name: visibleName, path: '/visible', host: 'test' } }),
        ]);
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [targetHome]: ['private'] } });
        storage.getState().setSessionTagAssignmentsOptimistic(targetHome, 'hidden-session', ['private']);
        const navigate = vi.fn();
        const card = (sessionId: string) => createElement(TranscriptToolResultCard, {
            tool: completed(WorkflowTriggerWriteResultV1Schema.parse({
                set: { ...set, scopeSessionId: sessionId }, triggerId, triggerRevision: 2,
            }), true),
            serverId: targetHome, mediaPreviewEnabled: false,
        });
        const screen = await renderWithSessionTranscriptSource(createElement(Fragment, null, card('hidden-session'), card('visible-session')), {
            ...createTestSessionTranscriptSource({ serverId: 'other-home', navigate }), kind: 'app',
        });
        expect(screen.getTextContent()).toContain(privateName);
        expect(screen.getTextContent()).toContain(visibleName);
        const openFirstDraft = () => act(async () => screen.findAllByTestId('transcript-automation-draft-review')[0]!.props.onPress());
        await openFirstDraft();
        expect(navigate).toHaveBeenCalledOnce();
        const destination = navigate.mock.calls[0]![0];
        await act(async () => { setScreenSharingPrivacyActive(true); });
        expect(screen.getTextContent()).not.toContain(privateName);
        expect(screen.getTextContent()).toContain(t('workflows.triggers.then.session'));
        expect(screen.getTextContent()).toContain(visibleName);
        await openFirstDraft();
        expect(navigate).toHaveBeenLastCalledWith(destination);
        await act(async () => { setScreenSharingPrivacyActive(false); });
        expect(screen.getTextContent()).toContain(privateName);
    });
    it('renders only the acknowledged paused trigger from a completed Action', async () => {
        const result = WorkflowTriggerWriteResultV1Schema.parse({ set, triggerId, triggerRevision: 2 });
        const screen = await renderWithSessionTranscriptSource(createElement(TranscriptToolResultCard, {
            tool: completed({ content: [{ type: 'text', text: JSON.stringify({ ok: true, result }) }] }, true),
            serverId: 'source-home', mediaPreviewEnabled: false,
        }), createTestSessionTranscriptSource({ serverId: 'source-home' }));
        expect(screen.findByTestId('transcript-automation-draft')).not.toBeNull();
        expect(screen.findByTestId('transcript-automation-draft-enable')).toBeNull();
    });

    it('does not offer a draft for an active trigger or a refused save', async () => {
        const result = { set: { ...set, triggers: [{ ...set.triggers[0], enabled: true }] }, triggerId };
        for (const output of [result, { ok: false, errorCode: 'version_mismatch', result: { set, triggerId } }]) {
            const screen = await renderWithSessionTranscriptSource(createElement(TranscriptToolResultCard, {
                tool: completed(output), mediaPreviewEnabled: false,
            }));
            expect(screen.findByTestId('transcript-automation-draft')).toBeNull();
        }
    });
});
