import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    renderWithSessionTranscriptSource,
    createTestSessionTranscriptSource,
    standardCleanup,
} from '@/dev/testkit';
import {
    installToolShellCommonModuleMocks,
    makeToolCall,
} from './ToolView.testHelpers';
import type { Message } from "@happier-dev/session-core/messages";
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const hoisted = vi.hoisted(() => ({
    ensureSidechainMessagesLoadedMock: vi.fn(async (_sidechainId: string) => 'not_ready' as const),
    chainTranscriptListSpy: vi.fn(),
}));

const ensureSidechainMessagesLoadedMock = hoisted.ensureSidechainMessagesLoadedMock;
const chainTranscriptListSpy = hoisted.chainTranscriptListSpy;

function renderScreen(element: React.ReactElement, inactive = false) {
    return renderWithSessionTranscriptSource(element, createTestSessionTranscriptSource({
        sessionId: 's1',
        interaction: { canSendMessages: true, canApprovePermissions: !inactive,
            ...(inactive ? { permissionDisabledReason: 'inactive' } : {}) },
        loadSidechain: hoisted.ensureSidechainMessagesLoadedMock,
    }));
}

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSidechainMessagesLoaded: hoisted.ensureSidechainMessagesLoadedMock,
    },
}));

vi.mock('@/components/sessions/transcript/motion/TranscriptCollapsible', () => ({
    TranscriptCollapsible: ({ expanded, children }: any) =>
        expanded ? React.createElement(React.Fragment, null, children) : null,
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('react-native-device-info', () => ({
    getDeviceType: () => 'Handset',
}));

installToolShellCommonModuleMocks({
    reactNative: async () =>
        (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
            View: 'View',
            Text: 'Text',
            ScrollView: 'ScrollView',
            Pressable: 'Pressable',
            AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
            Dimensions: { get: () => ({ width: 800, height: 600, scale: 2, fontScale: 2 }) },
            Platform: { OS: 'ios', select: (value: any) => value?.ios ?? value?.default ?? value?.web ?? null },
            useWindowDimensions: () => ({ width: 800, height: 600 }),
        }),
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    storage: async (importOriginal) =>
        (await import('@/dev/testkit/mocks/storage')).createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) => {
                    if (key === 'permissionPromptSurface') return 'transcript';
                    if (key === 'toolViewShowDebugByDefault') return false;
                    return false;
                } }),
            },
        }),
});

vi.mock('@/components/tools/renderers/core/_registry', () => ({
    usesStructuredToolDetailsPage: () => false,
    getToolViewComponent: () => null,
}));

vi.mock('@/components/tools/catalog', () => ({
    knownTools: {
        edit: { title: 'Edit' },
    },
}));

vi.mock('@/components/tools/renderers/system/StructuredResultView', () => ({
    StructuredResultView: () => null,
}));

vi.mock('@/components/sessions/transcript/ChainTranscriptList', () => ({
    ChainTranscriptList: (props: any) => {
        hoisted.chainTranscriptListSpy(props);
        return React.createElement('ChainTranscriptList', props, props.footer);
    },
}));

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: () => null,
}));

vi.mock('../permissions/PermissionFooter', () => ({
    PermissionFooter: (props: any) => React.createElement('PermissionFooter', props),
}));

const { ToolFullView } = await import('./ToolFullView');

describe('ToolFullView (permission pending)', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('renders PermissionFooter so users can approve/deny from the full view', async () => {

        const tool = makeToolCall({
            name: 'edit',
            state: 'running',
            input: {},
            result: null,
            completedAt: null,
            description: 'edit',
            permission: { id: 'perm1', status: 'pending' },
        });

        const screen = await renderScreen(
            React.createElement(ToolFullView, {
                tool,
                owningMessageId: 'tool-message-1',
                metadata: null,
                messages: [],
                sessionId: 's1',
            }),
        );

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(1);
    });

    it('does not render PermissionFooter for tools that have custom permission UIs', async () => {

        const tool = makeToolCall({
            name: 'AskUserQuestion',
            state: 'running',
            input: {},
            result: null,
            completedAt: null,
            description: 'question',
            permission: { id: 'perm1', status: 'pending' },
        });

        const screen = await renderScreen(
            React.createElement(ToolFullView, {
                tool,
                owningMessageId: 'tool-message-2',
                metadata: null,
                messages: [],
                sessionId: 's1',
            }),
        );

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(0);
    });

    it('renders PermissionFooter when transcript fallback is forced for details-only views', async () => {

        const tool = makeToolCall({
            name: 'edit',
            state: 'running',
            input: {},
            result: null,
            completedAt: null,
            description: 'edit',
            permission: { id: 'perm1', status: 'pending' },
        });

        const screen = await renderScreen(
            React.createElement(ToolFullView, {
                tool,
                owningMessageId: 'task-message-1',
                metadata: null,
                messages: [],
                sessionId: 's1',
                forcePermissionFooterInTranscript: true,
            }),
        );

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(1);
    });

    it('forces transcript permission prompts through the child transcript list when details-only fallback is active', async () => {

        const tool = makeToolCall({
            name: 'SubAgent',
            state: 'running',
            input: {},
            result: null,
            completedAt: null,
            description: 'Subagent',
        });

        const childToolMessage: Message = {
            kind: 'tool-call',
            id: 'child-1',
            localId: null,
            createdAt: 2,
            tool: makeToolCall({
                id: 'child-tool-1',
                name: 'Bash',
                state: 'running',
                input: { command: 'pwd' },
                result: null,
                completedAt: null,
                description: 'pwd',
                permission: { id: 'perm-1', kind: 'command', status: 'pending' },
            }),
            children: [],
        };

        const screen = await renderScreen(
            React.createElement(ToolFullView, {
                tool,
                owningMessageId: 'task-message-2',
                metadata: null,
                messages: [childToolMessage],
                sessionId: 's1',
                forcePermissionFooterInTranscript: true,
            }),
        );

        expect(screen).toBeDefined();
        expect(chainTranscriptListSpy).toHaveBeenCalledWith(expect.objectContaining({
            forcePermissionPromptsInTranscript: true,
        }));
    });

    it('renders a canceled permission decision when the stopped Session had a pending request', async () => {
        const tool = makeToolCall({
            name: 'edit',
            state: 'running',
            input: {},
            result: null,
            completedAt: null,
            description: 'edit',
            permission: { id: 'perm1', status: 'pending' },
        });

        const screen = await renderScreen(
            React.createElement(ToolFullView, {
                tool,
                owningMessageId: 'tool-message-3',
                metadata: null,
                messages: [],
                sessionId: 's1',
            }),
            true,
        );

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(0);
        expect(screen.findHostByTestId('tool-details-permission-decision')?.props.accessibilityLabel)
            .toBe('approvals.status.canceled');
    });
});
