import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { collectHostText, findPressableByText, makeToolViewProps, renderScreen } from '@/dev/testkit';
import { createReducer, reducer } from '@/sync/reducer/reducer';
import { normalizeRawMessage } from '@/sync/typesRaw/normalize';

const push = vi.hoisted(() => vi.fn());

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit');
    return createExpoRouterMock({ router: { push } }).module;
});

async function renderSendResult(content: unknown, metadata: unknown, canOpenFiles = true, root = '/work/app') {
    const call = normalizeRawMessage('call', null, 1, {
        role: 'agent',
        content: { type: 'output', data: {
            type: 'assistant', uuid: 'call',
            message: { role: 'assistant', content: [{
                type: 'tool_use', id: 'send', name: 'SendUserFile',
                input: { files: ['/work/app/report 100%.png', '/work/app/skipped.pdf', '/work/app-backup/outside.pdf'] },
            }] },
        } },
    });
    const message = normalizeRawMessage('result', null, 2, {
        role: 'agent',
        content: { type: 'output', data: {
            type: 'user', uuid: 'result',
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'send', content }] },
            toolUseResult: metadata,
        } },
    });
    if (!call || !message) throw new Error('Expected normalized Claude tool call and result');
    const toolMessage = reducer(createReducer(), [call, message]).messages.find((part) => part.kind === 'tool-call');
    if (!toolMessage || toolMessage.tool.state !== 'completed') throw new Error('Expected a completed Claude tool');

    const { getToolViewComponent } = await import('../core/_registry');
    const ToolView = getToolViewComponent(toolMessage.tool.name);
    if (!ToolView) throw new Error('Expected a tool renderer');
    return renderScreen(<ToolView {...makeToolViewProps(toolMessage.tool, {
        sessionId: 'session',
        metadata: { path: root, host: 'dev' },
        interaction: { canOpenFiles, canSendMessages: false, canApprovePermissions: false },
        detailLevel: 'summary',
    })} />);
}

// Representative native result shape, Claude Code 2.1.258–2.1.263.
// https://github.com/alamops/agetor/blob/main/docs/plans/send-files-to-user.md#wire-shapes--verified-from-15-real-transcripts-claude-code-2125821263-plus-one-live-probe
const delivery = {
    caption: 'Build report',
    display: 'attach',
    attachments: [
        { path: '/work/app/report 100%.png', size: 1024, media_type: 'image/png', pathValidated: true, file_uuid: 'file-image' },
        { path: '/work/app-backup/outside.pdf', size: 512, media_type: 'application/pdf', pathValidated: true, file_uuid: 'file-pdf' },
    ],
};

describe('SendUserFile in the transcript', () => {
    it.each([
        ['native', '2 file(s) delivered to user.', delivery],
        ['SDK', { content: '2 file(s) delivered to user.', tool_use_result: delivery }, undefined],
    ])('opens only confirmed workspace files through the session file route (%s)', async (_mode, content, metadata) => {
        push.mockClear();
        const { tree } = await renderSendResult(content, metadata);
        expect(collectHostText(tree)).toContain('Build report');
        expect(collectHostText(tree)).toContain('outside.pdf');
        expect(collectHostText(tree)).not.toContain('skipped.pdf');
        expect(findPressableByText(tree, 'outside.pdf')).toBeUndefined();
        const file = findPressableByText(tree, 'report 100%.png');
        expect(file).toBeDefined();
        file?.props.onPress();
        expect(push).toHaveBeenCalledWith('/session/session/file?path=report%20100%25.png');
    });

    it('does not open a path the legacy Files route would decode to a different file', async () => {
        const { tree } = await renderSendResult('1 file(s) delivered to user.', {
            attachments: [{ path: '/work/app/%2Foutside.pdf', size: 512, file_uuid: 'file-pdf' }],
        });
        expect(collectHostText(tree)).toContain('%2Foutside.pdf');
        expect(findPressableByText(tree, '%2Foutside.pdf')).toBeUndefined();
    });

    it('keeps the original filename spelling under a Windows workspace root', async () => {
        push.mockClear();
        const { tree } = await renderSendResult('1 file(s) delivered to user.', {
            attachments: [{ path: 'C:\\Work\\App\\Report.PDF', file_uuid: 'file-pdf' }],
        }, true, 'c:/work/app');
        const file = findPressableByText(tree, 'Report.PDF');
        expect(file).toBeDefined();
        file?.props.onPress();
        expect(push).toHaveBeenCalledWith('/session/session/file?path=Report.PDF');
    });

    it('keeps filenames visible without offering workspace actions on public transcripts', async () => {
        const { tree } = await renderSendResult('2 file(s) delivered to user.', delivery, false);
        expect(collectHostText(tree)).toContain('report 100%.png');
        expect(findPressableByText(tree, 'report 100%.png')).toBeUndefined();
    });

    it('offers no file action when Claude reports a delivery failure without an error flag', async () => {
        const failure = 'not delivered: this session is not on a project thread';
        const { tree } = await renderSendResult(failure, failure);
        expect(findPressableByText(tree, 'report 100%.png')).toBeUndefined();
    });
});
