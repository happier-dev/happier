import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';

import { collectHostText, createSessionFixture, makeToolCall, renderScreen, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createMixedAgentTranscriptFixture } from "../../../../../../../packages/session-core/src/testkit/sessionAgentTransitionFixtures.js";
import { buildSessionTranscriptAgentAttributionIndex } from "@happier-dev/session-core/messages";
import {
    SessionTranscriptAgentAttributionProvider,
    TranscriptRowSeqProvider,
} from '@/components/sessions/transcript/attribution/SessionTranscriptAgentAttributionContext';
import { installToolShellCommonModuleMocks } from './ToolView.testHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installToolShellCommonModuleMocks({
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) =>
                    key === 'toolViewTapAction' ? 'expand' : key === 'toolViewExpandedDetailLevelDefault' ? 'full' : null,
                }),
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

const { ToolView } = await import('./ToolView');
const { ToolTimelineRow } = await import('./ToolTimelineRow');

describe('Agent tool body policy', () => {
    afterEach(standardCleanup);

    it.each([
        { shell: 'card', Tool: ToolView, header: 'tool-view-header-primary' },
        { shell: 'timeline', Tool: ToolTimelineRow, header: 'tool-timeline-row' },
    ])('hides the generic body of an internal memory call in the $shell', async ({ Tool, header }) => {
        const tool = makeToolCall({ name: 'save_memory', state: 'completed', input: { fact: 'Fixture memory' }, result: { status: 'saved' } });
        const metadata = { ...createSessionFixture().metadata!, flavor: 'gemini' };
        const screen = await renderWithSessionTranscriptSource(<Tool tool={tool} metadata={metadata} />);
        await act(async () => { screen.pressByTestId(header); });
        expect(collectHostText(screen.tree)).not.toContain('toolView.input');
    });

    it('keeps known and MCP tools available under the same Agent policy', async () => {
        const { buildToolHeaderModel } = await import('../presentation/buildToolHeaderModel');
        const metadata = { ...createSessionFixture().metadata!, flavor: 'gemini' };
        for (const name of ['Read', 'mcp__test__search']) {
            const model = buildToolHeaderModel({
                tool: makeToolCall({ name }),
                metadata,
                iconSize: 16,
                iconColorPrimary: '#111',
                iconColorSecondary: '#555',
            });
            expect(model.hasSpecificView).toBe(true);
            expect(model.shouldHideBodyPermanently).toBe(false);
        }
    });
});

/**
 * The row sequence has to actually arrive. This renders the real component
 * through the real contexts rather than calling the resolver directly, because
 * the way this defect ships is a consumer that never receives the row identity.
 */
describe('ToolInlineBody historical Agent', () => {
    afterEach(() => {
        standardCleanup();
    });

    const CLAUDE_ERA_SEQ = 10;
    const CODEX_ERA_SEQ = 30;

    async function renderDeniedToolBodyAtSeq(seq: number | null) {
        const { ToolInlineBody } = await import('./ToolInlineBody');
        // The Session ran Claude, then switched to Codex, and is in read-only mode now.
        const index = buildSessionTranscriptAgentAttributionIndex(
            createMixedAgentTranscriptFixture({ sourceAgentId: 'claude', targetAgentId: 'codex' }).messages,
        );
        const tool = makeToolCall({
            name: 'Bash',
            state: 'error',
            permission: { id: 'p1', status: 'denied' },
        } as Parameters<typeof makeToolCall>[0]);

        const screen = await renderScreen(
            <SessionTranscriptAgentAttributionProvider value={index}>
                <TranscriptRowSeqProvider value={seq}>
                    <ToolInlineBody
                        mode="card"
                        tool={tool}
                        normalizedToolName="Bash"
                        metadata={{ flavor: 'codex', permissionMode: 'read-only' } as never}
                        messages={[]}
                        detailLevel="summary"
                        setHeaderActions={() => {}}
                    />
                </TranscriptRowSeqProvider>
            </SessionTranscriptAgentAttributionProvider>,
        );
        return collectHostText(screen.tree).join(' ');
    }

    it('does not blame Codex read-only mode for a denial made while Claude was running', async () => {
        expect(await renderDeniedToolBodyAtSeq(CLAUDE_ERA_SEQ)).toContain('errors.permissionDenied');
        expect(await renderDeniedToolBodyAtSeq(CLAUDE_ERA_SEQ)).not.toContain('errors.permissionDeniedReadOnlyMode');
    });

    it('still blames read-only mode for a row Codex really produced', async () => {
        expect(await renderDeniedToolBodyAtSeq(CODEX_ERA_SEQ)).toContain('errors.permissionDeniedReadOnlyMode');
    });

    it('keeps the live answer for a row with no sequence', async () => {
        expect(await renderDeniedToolBodyAtSeq(null)).toContain('errors.permissionDeniedReadOnlyMode');
    });
});
