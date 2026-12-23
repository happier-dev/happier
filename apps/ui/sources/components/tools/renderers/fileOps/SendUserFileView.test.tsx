import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { collectHostText, createMachineFixture, createSessionFixture, findPressableByText, makeToolViewProps, renderScreen } from '@/dev/testkit';
import { Modal, ModalProvider } from '@/modal';
import { setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { deriveTranscriptInteraction } from '@/utils/sessions/deriveTranscriptInteraction';

import { getToolDisplayTextProjector, getToolViewComponent } from '../core/_registry';
import { makeCompletedTool } from '../core/truncationView.testHelpers';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

const input = { files: ['/work/app/guide.pdf', '/work/app/demo.mp4', '/work/app/skipped.pdf'] };
const delivery = {
    caption: 'Build report',
    display: 'render',
    attachments: [
        { path: '/work/app/guide.pdf', media_type: 'application/pdf', file_uuid: 'guide' },
        { path: '/work/app/diagram.png', media_type: 'image/png', file_uuid: 'diagram' },
        { path: '/work/app/demo.mp4', media_type: 'video/mp4', file_uuid: 'demo' },
        { path: '/work/app-backup/outside.pdf', media_type: 'application/pdf', file_uuid: 'outside' },
    ],
};

async function renderDelivery(result: unknown, preview: boolean, agentRootPath?: string) {
    const serverId = 'file-delivery.test';
    if (preview) {
        await upsertServerProfile({ serverUrl: `https://${serverId}`, name: serverId });
        await setActiveServerId(serverId);
        const machine = createMachineFixture({ id: 'm1', active: true });
        storage.setState({
            sessions: { s1: createSessionFixture({ id: 's1', serverId, metadata: {
                machineId: machine.id, path: agentRootPath ?? '/work/app', host: 'dev',
                ...(agentRootPath ? { sessionWorkspaceLocationV1: {
                    v: 1, machineId: machine.id, agentPath: agentRootPath, machinePath: '/work/app',
                } } : {}),
            } }) },
            machines: { m1: machine },
            machineListByServerId: { [serverId]: [machine] },
        });
    }
    const tool = makeCompletedTool('SendUserFile', input, result);
    const ToolView = getToolViewComponent(tool.name);
    if (!ToolView) throw new Error('Expected the renderer registry to supply a tool view');
    return renderScreen(<ModalProvider><ToolView {...makeToolViewProps(tool, {
        sessionId: 's1', serverId, detailLevel: 'summary',
        interaction: { ...deriveTranscriptInteraction({ kind: 'public' }), canPreviewMedia: preview },
    })} /></ModalProvider>);
}

const previousState = storage.getState();
afterEach(() => {
    storage.setState(previousState, true);
    vi.restoreAllMocks();
});

describe('SendUserFile in the transcript', () => {
    it.each(['/work/app', '/sandbox/repo'])('opens the selected file from %s in the shared gallery for its machine workspace', async (agentRootPath) => {
        const show = vi.spyOn(Modal, 'show');
        const reported = {
            ...delivery,
            attachments: delivery.attachments.map((file) => ({ ...file, path: file.path.replace('/work/app', agentRootPath) })),
        };
        const screen = await renderDelivery({ content: '3 file(s) delivered to user.', tool_use_result: reported }, true, agentRootPath);
        try {
            expect(collectHostText(screen.tree)).toContain('Build report');
            expect(collectHostText(screen.tree)).not.toContain('skipped.pdf');
            expect(screen.findByTestId('send-user-file-image')).not.toBeNull();
            expect(findPressableByText(screen.tree, 'outside.pdf')).toBeUndefined();
            const demo = findPressableByText(screen.tree, 'demo.mp4');
            expect(demo).toBeDefined();
            await act(async () => demo?.props.onPress());
            expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
                initialIndex: 2,
                items: [
                    expect.objectContaining({ title: 'guide.pdf', kind: 'pdf' }),
                    expect.objectContaining({ title: 'diagram.png', kind: 'image' }),
                    expect.objectContaining({ title: 'demo.mp4', kind: 'video', source: expect.objectContaining({ source: {
                        kind: 'workspace', scope: expect.objectContaining({ serverId: 'file-delivery.test', machineId: 'm1', rootPath: '/work/app' }), filePath: 'demo.mp4',
                    } }) }),
                ],
            }) }));
        } finally {
            await screen.unmount();
        }
    });

    it('keeps confirmed filenames visible on public transcripts and projects only displayed copy', async () => {
        const screen = await renderDelivery(delivery, false);
        try {
            expect(collectHostText(screen.tree)).toContain('Build report');
            expect(collectHostText(screen.tree)).toContain('outside.pdf');
            expect(findPressableByText(screen.tree, 'guide.pdf')).toBeUndefined();
            expect(getToolDisplayTextProjector('SendUserFile')(makeCompletedTool('SendUserFile', input, delivery))
                .map((block) => block.text)).toEqual(['Build report']);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps files in attach mode without opening the gallery', async () => {
        const screen = await renderDelivery({ ...delivery, display: 'attach' }, true);
        try {
            expect(collectHostText(screen.tree)).toContain('demo.mp4');
            expect(findPressableByText(screen.tree, 'demo.mp4')).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });
});
