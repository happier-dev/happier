import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    renderWithSessionTranscriptSource as renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import {
    installToolShellCommonModuleMocks,
    makeToolCall,
} from './ToolView.testHelpers';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSidechainMessagesLoaded: vi.fn(),
    },
}));

installToolShellCommonModuleMocks({
    expoRouter: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
    reactNative: async () =>
        (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
            NativeModules: {},
            Platform: {
                OS: 'ios',
                select: (value: any) => value?.ios ?? value?.default ?? value?.web ?? null,
            },
        }),
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    storage: async (importOriginal) =>
        (await import('@/dev/testkit/mocks/storage')).createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) => {
                    if (key === 'toolViewDetailLevelDefault') return 'summary';
                    if (key === 'toolViewDetailLevelDefaultLocalControl') return 'title';
                    if (key === 'toolViewDetailLevelByToolName') return {};
                    if (key === 'toolViewShowDebugByDefault') return false;
                    if (key === 'permissionPromptSurface') return 'transcript';
                    return null;
                } }),
            },
        }),
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

vi.mock('@/components/tools/renderers/core/_registry', () => {
    const EmptyToolView = () => null;
    return {
        getToolViewComponent: (_toolName: string, options?: { includeUnknownFallback: boolean }) =>
            options?.includeUnknownFallback === false ? null : EmptyToolView,
    };
});

vi.mock('@/components/tools/catalog', () => ({
    knownTools: {
        ExitPlanMode: {
            title: 'Plan proposal',
        },
        exit_plan_mode: {
            title: 'Plan proposal',
        },
    },
}));

vi.mock('@/components/tools/renderers/system/MCPToolView', () => ({
    formatMCPTitle: () => 'MCP',
    formatMCPSubtitle: () => '',
}));

vi.mock('@/utils/errors/toolErrorParser', () => ({
    parseToolUseError: () => ({ isToolUseError: false }),
}));

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: () => null,
}));

vi.mock('../presentation/ToolSectionView', async (importOriginal) => {
    const { installToolSectionViewModuleMock } = await import('@/dev/testkit/mocks/toolSectionView');
    return installToolSectionViewModuleMock('fragment')(importOriginal);
});

vi.mock('../presentation/ToolError', () => ({
    ToolError: () => null,
}));

vi.mock('../permissions/PermissionFooter', () => ({
    PermissionFooter: () => React.createElement('PermissionFooter', null),
}));

vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: ['claude', 'codex', 'gemini', 'opencode'],
    DEFAULT_AGENT_ID: 'claude',
    getAgentCore: () => ({ toolRendering: { hideUnknownToolsByDefault: false } }),
    resolveAgentIdFromFlavor: () => null,
}));

const { ToolView } = await import('./ToolView');

describe('ToolView (ExitPlanMode)', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('does not render PermissionFooter for ExitPlanMode', async () => {

        const tool = makeToolCall({
            name: 'ExitPlanMode',
            state: 'running',
            input: { plan: 'plan' },
            completedAt: null,
            permission: { id: 'perm1', status: 'pending' },
        });

        const screen = await renderScreen(
            React.createElement(ToolView, { tool, metadata: null, messages: [], sessionId: 's1', messageId: 'm1',
                forcePermissionPromptsInTranscript: true }),
        );

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(0);
    });

    it('answers a plan asked as a permission in the one permission row', async () => {
        const tool = makeToolCall({ name: 'ExitPlanMode', state: 'running', input: { plan: 'plan' }, completedAt: null,
            permission: { id: 'perm1', status: 'pending', kind: 'permission' } });
        const screen = await renderScreen(React.createElement(ToolView, { tool, metadata: null, messages: [], sessionId: 's1', messageId: 'm1',
            forcePermissionPromptsInTranscript: true }));
        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(1);
        expect(screen.findAllByTestId('exit-plan-approve')).toHaveLength(0);
    });

    it('renders exactly one settled native guidance entry in tool history', async () => {
        const guidance = 'Use the existing test fixture';
        const tool = makeToolCall({ name: 'ExitPlanMode', state: 'error', input: { plan: 'Plan' },
            permission: { id: 'perm1', turnId: 'turn-1', status: 'denied',
                nativeChoice: { requirementId: 'perm1', choiceId: 'keep-planning', feedback: guidance },
                nativeChoices: { requirementId: 'perm1', source: 'native-test', choices: [
                    { id: 'keep-planning', label: 'Keep planning', decision: 'denied', scope: 'once', allowsFeedback: true,
                        response: { approved: false } },
                ] },
            },
        });
        const screen = await renderScreen(React.createElement(ToolView,
            { tool, metadata: null, messages: [], sessionId: 's1', messageId: 'm1' }));

        expect(screen.getTextContent().split(guidance)).toHaveLength(2);
    });

    it('renders PermissionFooter for normal tools', async () => {

        const tool = makeToolCall({
            name: 'Write',
            state: 'running',
            input: { file_path: '/tmp/x', content: 'x' },
            completedAt: null,
            permission: { id: 'perm1', status: 'pending' },
        });

        const screen = await renderScreen(
            React.createElement(ToolView, { tool, metadata: null, messages: [], sessionId: 's1', messageId: 'm1',
                forcePermissionPromptsInTranscript: true }),
        );

        expect(screen.findAllByType('PermissionFooter' as any).length).toBeGreaterThan(0);
    });
});
