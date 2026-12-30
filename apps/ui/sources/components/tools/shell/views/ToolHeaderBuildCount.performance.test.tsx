import { renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { collectHostText, installToolShellCommonModuleMocks, makeToolCall } from './ToolView.testHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let settings: Partial<Settings> = {};

const buildToolHeaderModelSpy = vi.hoisted(() => vi.fn());

installToolShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: 'ios', select: (value: any) => value?.ios ?? value?.default ?? value?.web ?? null },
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
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key) => key,
        });
    },
});

vi.mock('@/components/tools/shell/presentation/buildToolHeaderModel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/tools/shell/presentation/buildToolHeaderModel')>();
    return {
        ...actual,
        buildToolHeaderModel: (...args: Parameters<typeof actual.buildToolHeaderModel>) => {
            buildToolHeaderModelSpy(...args);
            return actual.buildToolHeaderModel(...args);
        },
    };
});

vi.mock('@/components/tools/renderers/core/_registry', () => {
    const EmptyToolView = () => null;
    return {
        getToolViewComponent: (_toolName: string, options?: { includeUnknownFallback: boolean }) =>
            options?.includeUnknownFallback === false ? null : EmptyToolView,
    };
});

vi.mock('@/components/tools/catalog', () => ({
    knownTools: {
        edit: {
            title: 'Edit',
            icon: (size: number, color: string) => React.createElement('ToolHeaderTestIcon', { size, color }),
            extractSubtitle: () => 'file.ts',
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

vi.mock('@/components/sessions/transcript/motion/TranscriptCollapsible', () => ({
    TranscriptCollapsible: ({ expanded, children }: any) =>
        expanded ? React.createElement(React.Fragment, null, children) : null,
}));

vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: ['claude', 'codex', 'gemini', 'opencode'],
    DEFAULT_AGENT_ID: 'claude',
    getAgentCore: () => ({ toolRendering: { hideUnknownToolsByDefault: false } }),
    resolveAgentIdFromFlavor: () => null,
}));

const { ToolView } = await import('./ToolView');
const { ToolTimelineRow } = await import('./ToolTimelineRow');
const { ToolTimelinePreviewRow } = await import('./timeline/ToolTimelinePreviewRow');

const COMPACT_DISPLAY_SETTINGS = {
    toolViewDetailLevelDefault: 'compact' as const,
    toolViewDetailLevelDefaultLocalControl: 'title' as const,
    toolViewDetailLevelByToolName: {},
    toolViewExpandedDetailLevelDefault: 'summary' as const,
    toolViewExpandedDetailLevelByToolName: {},
    toolViewTimelineFeedDefaultExpanded: false,
    toolViewTapAction: 'expand' as const,
    permissionPromptSurface: 'transcript' as const,
};

describe('ToolView & ToolTimelineRow header model build cost contract (CM-U1)', () => {
    beforeEach(() => {
        buildToolHeaderModelSpy.mockClear();
        settings = COMPACT_DISPLAY_SETTINGS;
    });

    afterEach(() => {
        standardCleanup();
    });

    it('invokes buildToolHeaderModel once per render in ToolView (compact density, iconSize 16) and preserves icon size', async () => {
        const tool = makeToolCall({ name: 'edit', state: 'completed', input: {}, description: null, result: { ok: true } });

        const screen = await renderWithSessionTranscriptSource(
            React.createElement(ToolView, { tool, metadata: null, messages: [], displaySettings: COMPACT_DISPLAY_SETTINGS }),
        );

        expect(buildToolHeaderModelSpy).toHaveBeenCalledTimes(1);
        const icons = screen.findAllByType('ToolHeaderTestIcon' as any);
        expect(icons).toHaveLength(1);
        expect(icons[0]?.props.size).toBe(16);
        expect(collectHostText(screen.tree).join(' ')).toContain('file.ts');
    });

    it('invokes buildToolHeaderModel once per render in ToolTimelineRow (compact density, iconSize 16) and preserves icon size', async () => {
        const tool = makeToolCall({ name: 'edit', state: 'completed', input: {}, description: null, result: { ok: true } });

        const screen = await renderWithSessionTranscriptSource(
            React.createElement(ToolTimelineRow, { tool, metadata: null, messages: [], displaySettings: COMPACT_DISPLAY_SETTINGS }),
        );

        expect(buildToolHeaderModelSpy).toHaveBeenCalledTimes(1);
        const icons = screen.findAllByType('ToolHeaderTestIcon' as any);
        expect(icons).toHaveLength(1);
        expect(icons[0]?.props.size).toBe(16);
        expect(collectHostText(screen.tree).join(' ')).toContain('file.ts');
    });

    it('invokes buildToolHeaderModel once per render in ToolTimelinePreviewRow (compact density, iconSize 16) and preserves icon size', async () => {
        const tool = makeToolCall({ name: 'edit', state: 'completed', input: {}, description: null, result: { ok: true } });
        const toolMessage = {
            kind: 'tool-call' as const,
            id: 'preview-tool-1',
            localId: null,
            createdAt: tool.createdAt,
            tool,
            children: [],
        };

        const screen = await renderWithSessionTranscriptSource(
            React.createElement(ToolTimelinePreviewRow, { toolMessage, metadata: null }),
        );

        expect(buildToolHeaderModelSpy).toHaveBeenCalledTimes(1);
        const icons = screen.findAllByType('ToolHeaderTestIcon' as any);
        expect(icons).toHaveLength(1);
        expect(icons[0]?.props.size).toBe(16);
        expect(collectHostText(screen.tree).join(' ')).toContain('file.ts');
    });

    it('preserves icon size 18 in comfortable density and updates icon size without extra buildToolHeaderModel calls on expand', async () => {
        const tool = makeToolCall({ name: 'edit', state: 'completed', input: {}, description: null, result: { ok: true } });

        const screen = await renderWithSessionTranscriptSource(
            React.createElement(ToolView, { tool, metadata: null, messages: [], displaySettings: COMPACT_DISPLAY_SETTINGS }),
        );
        expect(buildToolHeaderModelSpy).toHaveBeenCalledTimes(1);
        expect(screen.findAllByType('ToolHeaderTestIcon' as any)[0]?.props.size).toBe(16);

        await screen.pressByTestIdAsync('tool-view-header-primary');
        expect(buildToolHeaderModelSpy).toHaveBeenCalledTimes(1);
        expect(screen.findAllByType('ToolHeaderTestIcon' as any)[0]?.props.size).toBe(18);
    });
});
