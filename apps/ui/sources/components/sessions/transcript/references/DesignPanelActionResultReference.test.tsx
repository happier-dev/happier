import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';

import { makeToolCall, renderScreen, standardCleanup } from '@/dev/testkit';
import { SessionCompanionRevealPortProvider } from '@/components/sessions/companion/presentation/SessionCompanionRevealPort';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const { TranscriptToolResultCard } = await import('./TranscriptToolResultCard');

const action = { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.panelStart };
const START = formatQualifiedPluginActionId(action);
const briefInput = { brief: 'A calmer checkout' };
const directInput = { actionId: START, input: briefInput };
const generalInput = { actionId: 'action.invoke', input: { action, input: briefInput } };
const OPEN = 'sessionBoard.companion.actions.openOnBoard';

async function renderStart(result: unknown, sessionId = 'session-1', input: unknown = directInput) {
    const revealed: string[] = [];
    const screen = await renderScreen(
        <SessionCompanionRevealPortProvider address={{ serverId: 'home', sessionId: 'session-1' }}
            openFullSurface={() => {}} revealAfterMutation={() => {}} revealBoardItem={itemId => { revealed.push(itemId); }}>
            <TranscriptToolResultCard mediaPreviewEnabled serverId="home" sessionId={sessionId} tool={makeToolCall({
                name: 'mcp__happier__action_execute', state: 'completed',
                input, result: JSON.stringify(result),
            })} />
        </SessionCompanionRevealPortProvider>,
    );
    return { screen, revealed };
}

afterEach(standardCleanup);

describe('a Design panel in the chat that started it', () => {
    it.each([['qualified', directInput], ['action.invoke', generalInput]] as const)(
        'says what %s put on the Board and opens the Board at that card', async (_form, input) => {
        const { screen, revealed } = await renderStart({ ok: true, result: { run: { id: 'panel-run' }, admission: 'created' } }, 'session-1', input);
        const text = screen.getTextContent();
        expect(text).toContain('sessionBoard.companion.actions.designExploration');
        expect(text).toContain('A calmer checkout');
        expect(text).toContain(OPEN);
        screen.pressByTestId('transcript-design-panel');
        expect(revealed).toEqual(['panel-run']);
    });

    it('keeps the row readable where the Board of that Session is not shown', async () => {
        const { screen } = await renderStart({ ok: true, result: { run: { id: 'panel-run' }, admission: 'created' } }, 'session-2');
        expect(screen.getTextContent()).toContain('A calmer checkout');
        expect(screen.getTextContent()).not.toContain(OPEN);
    });

    it('shows no panel for a start that was refused or is waiting for approval', async () => {
        for (const result of [{ ok: false, errorCode: 'forbidden' }, { ok: true, result: { kind: 'approval_request_created', artifactId: 'a', actionId: START } }]) {
            const { screen } = await renderStart(result);
            expect(screen.getTextContent()).toBe('');
        }
    });
});
