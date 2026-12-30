import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';
import { installToolShellCommonModuleMocks } from './ToolView.testHelpers';

installToolShellCommonModuleMocks({
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) => {
                    if (key === 'toolViewDetailLevelDefault') return 'title';
                    if (key === 'toolViewDetailLevelDefaultLocalControl') return 'title';
                    if (key === 'toolViewExpandedDetailLevelDefault') return 'full';
                    if (key === 'toolViewExpandedDetailLevelByToolName') return { mcp__happier__action_execute: 'summary' };
                    if (key === 'toolViewTapAction') return 'expand';
                    return null;
                } }),
            },
        });
    },
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const { ToolView } = await import('./ToolView');

function readStoredCall(name: string, result: unknown, failed: boolean) {
    const state = createReducer();
    const row = (id: string, block: NonNullable<Extract<Parameters<typeof reducer>[1][number], { role: 'agent' }>['content']>[number]) => ({
        id, role: 'agent' as const, localId: null, createdAt: 1, isSidechain: false, content: [block],
    });
    reducer(state, [row('call', {
        type: 'tool-call', id: 'tool', name, input: {}, description: null, uuid: 'call', parentUUID: null,
    })]);
    const updated = reducer(state, [row('result', {
        type: 'tool-result', tool_use_id: 'tool', content: result, is_error: failed, uuid: 'result', parentUUID: null,
    })]).messages.find((message) => message.kind === 'tool-call');
    if (!updated) throw new Error('Expected the stored tool call');
    return updated.tool;
}

async function renderStoredCall(name: string, result: unknown, failed: boolean) {
    const tool = readStoredCall(name, result, failed);
    return renderWithSessionTranscriptSource(<ToolView tool={tool} metadata={null} messageId="call" />);
}

describe('stored tool result presentation', () => {
    afterEach(standardCleanup);

    const mcp = 'mcp__db__query';
    const mcpMetadata = { _mcp: { serverId: 'db', toolId: 'query' } };

    it.each([
        { name: mcp, result: { value: 'connection refused', ...mcpMetadata }, reason: 'connection refused' },
        { name: 'Write', result: { value: 'destination is read-only', _acp: { kind: 'edit' } }, reason: 'destination is read-only' },
        {
            name: mcp,
            result: { value: '<tool_use_error>resource was removed</tool_use_error>', ...mcpMetadata },
            reason: 'resource was removed',
        },
        { name: 'other', result: { output: 'connection refused', _acp: { kind: 'other' } }, reason: 'connection refused' },
        {
            name: 'other', result: { output: [{ type: 'content', content: { type: 'text', text: 'connection reset' } }], _acp: { kind: 'other' } },
            reason: 'connection reset',
        },
        { name: 'db_query', result: { content: [{ type: 'text', text: 'connection refused' }], _acp: {} }, reason: 'connection refused' },
        { name: mcp, result: 'database unavailable', reason: 'database unavailable' },
    ])('shows $reason in the closed and open row', async ({ name, result, reason }) => {
        const screen = await renderStoredCall(name, result, true);

        expect.soft(screen.getTextContent()).toContain(reason);
        await act(async () => screen.pressByTestId('tool-view-header-primary'));
        const openText = screen.getTextContent();
        expect(openText).toContain(reason);
        expect(openText).not.toContain('"_acp"');
        expect(openText).not.toContain('"value"');
        expect(openText).not.toContain('<tool_use_error>');
    });

    it.each([
        { errorCode: 'feature_disabled', details: { featureId: 'workflows' },
            cause: 'automationPages.gate.serverTitle' },
        { errorCode: 'unsupported_action', details: { cause: 'unfamiliar_policy' }, cause: null },
    ])('shows the typed Action refusal ($errorCode) in the collapsed and expanded card',
        async ({ errorCode, details, cause }) => {
            const result = JSON.stringify({ ok: false, errorCode, error: errorCode, details });
            const tool = {
                ...readStoredCall('mcp__happier__action_execute', {
                    content: [{ type: 'text', text: result }], structuredContent: null, text: result,
                    _mcp: { serverId: 'happier', toolId: 'action_execute' },
                }, false),
                input: { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: {} },
            };
            const screen = await renderWithSessionTranscriptSource(<ToolView tool={tool} metadata={null} messageId="call" />);
            expect(screen.getTextContent()).toContain('toolView.actionOutcome.refused');
            if (cause) expect.soft(screen.getTextContent()).toContain(cause);

            await act(async () => screen.pressByTestId('tool-view-header-primary'));
            expect(screen.getTextContent()).toContain('toolView.actionOutcome.refused');
            expect(screen.findByTestId('mcp-tool-action-failure-details')).toBeTruthy();
            if (cause) {
                expect(screen.getTextContent().split(cause)).toHaveLength(2);
            } else {
                expect(screen.findByTestId('mcp-tool-action-failure')).toBeTruthy();
            }
        },
    );

    it.each(['db_query', mcp])('renders a wrapped text success for %s without the storage envelope', async (name) => {
        const screen = await renderStoredCall(name, { value: '3 rows', _acp: {} }, false);
        await act(async () => screen.pressByTestId('tool-view-header-primary'));
        expect(screen.getTextContent()).toContain('3 rows');
        expect(screen.getTextContent()).not.toContain('"value"');
        expect(screen.getTextContent()).not.toContain('"_acp"');
    });

    it.each([
        { value: '3 rows', ...mcpMetadata },
        { value: '3 rows', rowCount: 3, ...mcpMetadata },
    ])('keeps structured success output with a value field', async (result) => {
        const screen = await renderStoredCall(mcp, result, false);
        expect(screen.getTextContent()).not.toContain('3 rows');

        await act(async () => screen.pressByTestId('tool-view-header-primary'));
        expect(screen.getTextContent()).toMatch(/"value"\s*:\s*"3 rows"/);
        expect(screen.findAllByTestId('tool-error-body')).toHaveLength(0);
    });
});
