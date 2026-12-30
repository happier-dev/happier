import { renderWithSessionTranscriptSource, createTestSessionTranscriptSource } from '@/dev/testkit';
import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, findTestInstanceByTypeWithProps, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { installToolShellCommonModuleMocks } from './ToolView.testHelpers';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ensureSidechainMessagesLoadedMock = vi.fn(async (_sessionId: string, _sidechainId: string): Promise<'loaded' | 'not_ready' | 'in_flight'> => 'loaded');
const pushSpy = vi.fn();
const navigateWithBlurOnWebSpy = vi.hoisted(() => vi.fn((action: () => void) => action()));

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSidechainMessagesLoaded: ensureSidechainMessagesLoadedMock,
    },
}));

vi.mock('@/utils/platform/navigateWithBlurOnWeb', () => ({
    navigateWithBlurOnWeb: navigateWithBlurOnWebSpy,
}));

installToolShellCommonModuleMocks({
    expoRouter: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: {
                push: pushSpy,
                back: vi.fn(),
                replace: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    text: {
                        secondary: '#555555',
                    },
                },
            },
        });
    },
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) => settings[key] ?? settingsDefaults[key] }),
            },
        });
    },
});

vi.mock('@/components/ui/text/Text', async () => {
    return {
        Text: (props: any) => React.createElement('Text', props, props.children),
        TextInput: (props: any) => React.createElement('TextInput', props),
        TextSelectabilityScope: (props: any) => React.createElement('TextSelectabilityScope', props, props.children),
    };
});

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

vi.mock('@/components/tools/catalog', async (importOriginal) => ({
    // A waiting plan is read through its real entry; every other tool stays unknown here.
    knownTools: { ExitPlanMode: (await importOriginal<typeof import('@/components/tools/catalog')>()).knownTools.ExitPlanMode },
}));

vi.mock('@/components/tools/renderers/system/MCPToolView', () => ({
    formatMCPTitle: (name: string) => name,
    formatMCPSubtitle: () => null,
}));

const specificToolViewMock = vi.fn((props: any) => React.createElement('SpecificToolView', props));
vi.mock('@/components/tools/renderers/core/_registry', () => ({
    getToolViewComponent: () => specificToolViewMock,
}));

vi.mock('@/components/tools/shell/presentation/ToolSectionView', async (importOriginal) => {
    const { installToolSectionViewModuleMock } = await import('@/dev/testkit/mocks/toolSectionView');
    return installToolSectionViewModuleMock('host')(importOriginal);
});

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: (props: any) => React.createElement('CodeView', props),
}));

vi.mock('@/components/tools/shell/presentation/ToolHeaderActionsContext', () => ({
    ToolHeaderActionsContext: { Provider: ({ children }: any) => children },
}));

vi.mock('@/components/tools/renderers/system/StructuredResultView', () => ({
    StructuredResultView: () => React.createElement('StructuredResultView'),
}));

vi.mock('@/utils/errors/toolErrorParser', () => ({
    parseToolUseError: () => ({ isToolUseError: false }),
}));

vi.mock('@/components/tools/shell/presentation/ToolError', () => ({
    ToolError: () => React.createElement('ToolError'),
}));

vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: [],
    DEFAULT_AGENT_ID: 'claude',
    resolveAgentIdFromFlavor: () => null,
    getAgentCore: () => ({ toolRendering: { hideUnknownToolsByDefault: false } }),
}));

// Load the real owner after boundary setup so cold module evaluation is outside a test and its act lifetime.
const { changedPlanAnswer } = await import('@/components/sessions/plans/offeredPlanAnswer');
const { ToolTimelineRow } = await import('./ToolTimelineRow');

let settings: Partial<Settings> = {};

async function renderToolTimelineRow(overrides: Record<string, unknown> = {}, readOnly = false) {
    const tool = {
        name: 'read',
        state: 'completed',
        input: {},
        createdAt: 1,
        startedAt: 1,
        completedAt: 2,
        description: null,
        result: {},
        ...(overrides.tool as Record<string, unknown> | undefined),
    } as any;

    return renderWithSessionTranscriptSource(
        <ToolTimelineRow
            tool={tool}
            metadata={null}
            {...Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== 'tool'))}
        />, createTestSessionTranscriptSource({ navigate: readOnly ? null : pushSpy, actions: readOnly ? null : {} as never,
            interaction: { canSendMessages: !readOnly, canApprovePermissions: !readOnly }, loadSidechain: readOnly ? null : (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }));
}

function findHeaderTitleFontSize(screen: Awaited<ReturnType<typeof renderToolTimelineRow>>) {
    const titleText = findTestInstanceByTypeWithProps(screen, 'Text' as any, { numberOfLines: 1 });
    expect(titleText).toBeTruthy();
    const style = titleText!.props?.style;
    const styleArray = Array.isArray(style) ? style : [style];
    const merged = Object.assign({}, ...styleArray.filter(Boolean));
    return merged.fontSize;
}

// The row owns which spinner it shows and the colour it passes; how the spinner draws that colour
// depends on the user's loading indicator style.
async function findSpinner(screen: Awaited<ReturnType<typeof renderToolTimelineRow>>) {
    const { ActivitySpinner } = await import('@/components/ui/feedback/ActivitySpinner');
    return screen.findAllByType(ActivitySpinner)[0];
}

function readSpinnerColor(spinner: Awaited<ReturnType<typeof findSpinner>>) {
    return spinner?.props?.color;
}

describe('ToolTimelineRow (tap action)', () => {
    beforeEach(() => {
        pushSpy.mockClear();
        navigateWithBlurOnWebSpy.mockClear();
        specificToolViewMock.mockClear();
        ensureSidechainMessagesLoadedMock.mockReset();
        ensureSidechainMessagesLoadedMock.mockResolvedValue('loaded');
        settings = {
            toolViewDetailLevelDefault: 'title',
            toolViewDetailLevelDefaultLocalControl: 'summary',
            toolViewDetailLevelByToolName: {},
            toolViewExpandedDetailLevelDefault: 'summary',
            toolViewExpandedDetailLevelByToolName: {},
            toolViewTimelineFeedDefaultExpanded: false,
            toolViewTapAction: 'expand',
        };
    });

    afterEach(() => {
        standardCleanup();
    });

    it('toggles expand when tap action is expand', async () => {
        const screen = await renderToolTimelineRow({
            sessionId: 's1',
            messageId: 'm1',
        });

        expect(screen.findByTestId('tool-timeline-body')).toBeNull();
        expect(screen.findAllByType('SpecificToolView' as any)).toHaveLength(0);

        await act(async () => {
            screen.pressByTestId('tool-timeline-row');
        });

        expect(screen.findByTestId('tool-timeline-body')).not.toBeNull();
        expect(screen.findAllByType('SpecificToolView' as any)).toHaveLength(1);
    });

    it('keeps the header density stable when toggling expand', async () => {
        const screen = await renderToolTimelineRow({
            sessionId: 's1',
            messageId: 'm1',
        });

        const beforeFontSize = findHeaderTitleFontSize(screen);

        await act(async () => {
            screen.pressByTestId('tool-timeline-row');
        });

        expect(findHeaderTitleFontSize(screen)).toBe(beforeFontSize);
    });

    it('prefers a stable server route when tap action is open and the message is already persisted', async () => {
        settings = { ...settings, toolViewTapAction: 'open' };

        const screen = await renderToolTimelineRow({
            tool: {
                id: 'call_read_1',
            },
            sessionId: 's1',
            serverId: 'home-b',
            messageId: 'server:server-msg-1',
        });

        await act(async () => {
            screen.pressByTestId('tool-timeline-row');
        });

        expect(navigateWithBlurOnWebSpy).toHaveBeenCalledTimes(1);
        expect(pushSpy).toHaveBeenCalledTimes(1);
        expect(pushSpy).toHaveBeenCalledWith('/session/s1/message/server%3Aserver-msg-1?serverId=home-b');
        expect(screen.findAllByType('SpecificToolView' as any)).toHaveLength(0);
    });

    it('expands without routing or hydrating the sidechain when tool navigation is disabled', async () => {
        settings = { ...settings, toolViewTapAction: 'open' };

        const screen = await renderToolTimelineRow({
            tool: {
                id: 'subagent_run_1',
                name: 'SubAgentRun',
            },
            sessionId: 's1',
            interaction: { canSendMessages: true, canApprovePermissions: true },
        }, true);

        expect(screen.getTextContent()).not.toContain('toolView.open');

        await act(async () => {
            screen.pressByTestId('tool-timeline-row');
        });
        await flushHookEffects();

        expect(pushSpy).not.toHaveBeenCalled();
        expect(screen.findAllByType('SpecificToolView' as any)).toHaveLength(1);
        expect(ensureSidechainMessagesLoadedMock).not.toHaveBeenCalled();
    });

    it('auto-expands pending questions without a second header status', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'AskUserQuestion',
                state: 'running',
                completedAt: null,
                permission: {
                    id: 'perm-1',
                    status: 'pending',
                    kind: 'user_action',
                },
            },
            sessionId: 's1',
            messageId: 'm1',
        });

        expect(screen.findByTestId('tool-timeline-body')).not.toBeNull();
        expect(screen.findAllByType('SpecificToolView' as any)).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain('status.waitingForYourResponse');
        expect(screen.getTextContent()).not.toContain('status.actionRequired');
    });

    it('keeps action-required status for pending non-question user actions', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'ExitPlanMode',
                state: 'running',
                completedAt: null,
                permission: {
                    id: 'perm-plan-1',
                    status: 'pending',
                    kind: 'user_action',
                },
            },
            sessionId: 's1',
            messageId: 'm-plan-1',
        });

        expect(screen.getTextContent()).toContain('status.actionRequired');
        expect(screen.getTextContent()).not.toContain('status.waitingForYourResponse');
    });

    // Seen live 12-30: after a reload the stored answer names no person, and a changed plan read "Permission denied" in red.
    it.each([
        { name: 'a changed plan', result: changedPlanAnswer('ExitPlanMode', { plan: 'Check tablets too' }), native: true, shown: 'session.planOutput.changed' },
        { name: 'a plan changed earlier', result: JSON.stringify({ plan: 'Check tablets too' }), native: true, shown: 'session.planOutput.changed' },
        { name: 'a declined plan', result: 'Permission denied', native: true, shown: 'approvals.status.rejected' },
        { name: 'a declined plan without offered choices', result: 'Permission denied', native: false, shown: 'approvals.status.rejected' },
    ])('says what the person answered to $name after a reload', async ({ result, native, shown }) => {
        const screen = await renderToolTimelineRow({ sessionId: 's1', messageId: 'm-plan-1', tool: {
            name: 'ExitPlanMode', state: 'error', input: { plan: 'Check phones' }, result,
            permission: { id: 'perm-plan-1', status: 'denied', ...(native ? {
                nativeChoice: { requirementId: 'offer', choiceId: 'deny' },
                nativeChoices: { requirementId: 'offer', source: 'claude', choices: [
                    { id: 'deny', label: 'Deny', decision: 'denied', scope: 'once', response: { approved: false } },
                ] },
            } : {}) },
        } });
        const text = screen.getTextContent();
        expect(text).toContain(shown);
        expect(text).not.toContain('errors.permissionDenied');
        expect(text).not.toContain('Deny');
        expect(text).not.toContain('Check tablets too');
    });

    // A phone draws tool rows at their title; a started plan still shows itself and the way to its Tasks.
    it.each([390, 1440])('shows a started plan below its head without a press at %i wide', async width => {
        const { Dimensions } = await import('react-native');
        const window = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        settings = { ...settings, toolViewDetailLevelDefault: 'default' };
        try {
            const screen = await renderToolTimelineRow({ sessionId: 's1', messageId: 'm-plan-1', tool: {
                name: 'ExitPlanMode', input: { plan: 'Check phones' }, permission: { id: 'perm-plan-1', status: 'approved' },
            } });
            expect(screen.findAllByType('SpecificToolView' as any).map(view => view.props.detailLevel)).toEqual(['summary']);
        } finally { window.mockRestore(); }
    });

    it('shows a header error indicator only for failed tool rows', async () => {
        const failedScreen = await renderToolTimelineRow({
            tool: {
                name: 'SearchContent',
                state: 'error',
                result: {
                    content: 'ripgrep timed out',
                },
            },
        });

        expect(failedScreen.findByTestId('tool-timeline-row-error')).not.toBeNull();

        standardCleanup();

        const completedScreen = await renderToolTimelineRow({
            tool: {
                name: 'SearchContent',
                state: 'completed',
                result: {
                    content: 'ok',
                },
            },
        });

        expect(completedScreen.findByTestId('tool-timeline-row-error')).toBeNull();
    });

    it('shows a header error indicator when tool_use_result is an error string even if the tool state is completed', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'SearchContent',
                state: 'completed',
                result: {
                    tool_use_result: 'Error: Ripgrep search timed out after 20 seconds.',
                },
            },
        });

        expect(screen.findByTestId('tool-timeline-row-error')).not.toBeNull();
    });

    it.each([
        {
            label: 'the top-level Happier tools envelope failed',
            result: {
                content: [{
                    type: 'text',
                    text: '{"v":1,"ok":false,"kind":"tools_call","error":{"code":"invalid_parameters","message":"invalid_parameters"}}\n\n\nCommand exited with code 1',
                }],
                details: {},
            },
        },
        {
            label: 'a delegate target inside the successful Happier tools envelope failed',
            result: {
                content: [{
                    type: 'text',
                    text: '{"v":1,"ok":true,"kind":"tools_call","data":{"source":"happier","tool":"subagents_delegate_start","isError":false,"output":{"intent":"delegate","sessionId":"cmst8oicm00xztmweb5hjqql6","results":[{"key":"agent:claude","ok":false,"error":"invalid_parameters","errorCode":"invalid_parameters"}]}}}\n',
                }],
                details: null,
            },
        },
    ])('shows a header error indicator when a completed tool result reports that $label', async ({ result }) => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'Bash',
                state: 'completed',
                result,
            },
        });

        expect(screen.findByTestId('tool-timeline-row-error')).not.toBeNull();
    });

    it('keeps a completed aggregate result successful when every delegate target succeeded', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'Bash',
                state: 'completed',
                result: {
                    content: [{
                        type: 'text',
                        text: '{"v":1,"ok":true,"kind":"tools_call","data":{"source":"happier","tool":"subagents_delegate_start","isError":false,"output":{"intent":"delegate","sessionId":"session-1","results":[{"key":"agent:claude","ok":true}]}}}\n',
                    }],
                    details: null,
                },
            },
        });

        expect(screen.findByTestId('tool-timeline-row-error')).toBeNull();
    });

    it('does not treat unrelated JSON written by a successful tool as a tool-call failure envelope', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'Bash',
                state: 'completed',
                result: {
                    content: [{ type: 'text', text: '{"ok":false,"reason":"domain payload"}\n' }],
                    details: null,
                },
            },
        });

        expect(screen.findByTestId('tool-timeline-row-error')).toBeNull();
    });

    it('shows an error for an unavailable tool whose stdout contains a failed Happier tools envelope', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'subagents.delegate.start',
                state: 'unavailable',
                result: {
                    stdout: '{"v":1,"ok":false,"kind":"tools_call","error":{"code":"unknown_tool","message":"Unknown built-in Happier tool: subagents.delegate.start"}}\n',
                },
            },
        });

        expect(screen.findByTestId('tool-timeline-row-error')).not.toBeNull();

        standardCleanup();

        const neutralScreen = await renderToolTimelineRow({
            tool: {
                name: 'UnknownTool',
                state: 'unavailable',
                result: { stdout: '{"ok":false,"reason":"domain payload"}\n' },
            },
        });

        expect(neutralScreen.findByTestId('tool-timeline-row-error')).toBeNull();
    });

    it('preloads sidechain messages when a Task tool is expanded', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                id: 'tool_task_1',
                name: 'Task',
            },
            sessionId: 's1',
            messageId: 'm1',
        });

        expect(ensureSidechainMessagesLoadedMock).not.toHaveBeenCalled();

        await act(async () => {
            screen.pressByTestId('tool-timeline-row');
        });
        await flushHookEffects();

        expect(ensureSidechainMessagesLoadedMock).toHaveBeenCalledWith('s1', 'tool_task_1');
    });

    it('shows sidechain loading only while an expanded Task transcript request is in flight', async () => {
        const request = createDeferred<'loaded' | 'not_ready' | 'in_flight'>();
        ensureSidechainMessagesLoadedMock.mockReturnValueOnce(request.promise);

        const screen = await renderToolTimelineRow({
            tool: {
                id: 'tool_task_1',
                name: 'Task',
            },
            sessionId: 's1',
            messageId: 'm1',
            messages: [],
        });

        await act(async () => {
            screen.pressByTestId('tool-timeline-row');
        });
        await flushHookEffects();

        expect(screen.findByTestId('tool-sidechain-loading')).not.toBeNull();
        expect(screen.getTextContent()).toContain('common.loading');

        await act(async () => {
            request.resolve('loaded');
            await request.promise;
        });
        await flushHookEffects();

        // The finished task's transcript came back empty: the line says so instead of still loading.
        expect(screen.getTextContent()).not.toContain('common.loading');
        expect(screen.getTextContent()).toContain('session.subagents.details.empty');
    });

    it('surfaces an unavailable affordance (not a perpetual spinner) when expanded sidechain hydration fails terminally', async () => {
        const previousMaxRetries = process.env.EXPO_PUBLIC_HAPPIER_ENSURE_SIDECHAIN_MAX_RETRIES;
        process.env.EXPO_PUBLIC_HAPPIER_ENSURE_SIDECHAIN_MAX_RETRIES = '0';
        try {
            ensureSidechainMessagesLoadedMock.mockResolvedValue('not_ready');

            const screen = await renderToolTimelineRow({
                tool: {
                    id: 'tool_task_1',
                    name: 'Task',
                },
                sessionId: 's1',
                messageId: 'm1',
                messages: [],
            });

            await act(async () => {
                screen.pressByTestId('tool-timeline-row');
            });
            await flushHookEffects();

            const statusNode = screen.findByTestId('tool-sidechain-loading');
            expect(statusNode).not.toBeNull();
            expect(screen.getTextContent()).toContain('common.unavailable');
            expect(statusNode?.findAllByProps({ accessibilityRole: 'progressbar' })).toHaveLength(0);
        } finally {
            if (previousMaxRetries === undefined) {
                delete process.env.EXPO_PUBLIC_HAPPIER_ENSURE_SIDECHAIN_MAX_RETRIES;
            } else {
                process.env.EXPO_PUBLIC_HAPPIER_ENSURE_SIDECHAIN_MAX_RETRIES = previousMaxRetries;
            }
        }
    });

    it('shows a running indicator in the header for Task tools', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'Task',
                state: 'running',
                input: { description: 'Do stuff' },
                completedAt: null,
                result: null,
            },
            sessionId: 's1',
            messageId: 'm1',
        });

        expect(await findSpinner(screen)).toBeTruthy();
    });

    it('uses the neutral loading color in the header for running Task tools', async () => {
        const screen = await renderToolTimelineRow({
            tool: {
                name: 'Task',
                state: 'running',
                completedAt: null,
                result: null,
            },
            sessionId: 's1',
            messageId: 'm1',
        });

        const spinner = await findSpinner(screen);
        expect(readSpinnerColor(spinner)).toBe('#555555');
    });
});
