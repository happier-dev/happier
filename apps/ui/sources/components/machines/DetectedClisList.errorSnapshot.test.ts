import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ReactTestInstance } from 'react-test-renderer';
import type { MachineCapabilitiesCacheState } from '@/hooks/server/useMachineCapabilitiesCache';
import type { CapabilityDetectResult, CapabilityId } from '@/sync/api/capabilities/capabilitiesProtocol';
import { renderScreen } from '@/dev/testkit';
import { installMachineComponentCommonModuleMocks } from './machineComponentTestHelpers';
import { DetectedClisList } from './DetectedClisList';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installMachineComponentCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'ios',
                select: <T,>(options: { default?: T; ios?: T }) => options.default ?? options.ios ?? null,
            },
            AppState: {
                addEventListener: () => ({ remove: () => {} }),
            },
            Text: 'Text',
            View: 'View',
        });
    },
});

vi.unmock('@/components/ui/icons/Icon');
vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: { leftElement?: React.ReactNode }) => React.createElement('Item', props, props.leftElement),
}));

vi.mock('@/agents/hooks/useEnabledAgentIds', () => ({
    useEnabledAgentIds: () => ['claude', 'codex', 'cursor'],
}));

vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: ['claude', 'codex', 'cursor'],
    DEFAULT_AGENT_ID: 'claude',
    getAgentCore: (agentId: string) => {
        if (agentId === 'claude') {
            return { displayNameKey: 'agentInput.agent.claude', cli: { detectKey: 'claude' } };
        }
        if (agentId === 'codex') {
            return { displayNameKey: 'agentInput.agent.codex', cli: { detectKey: 'codex' } };
        }
        if (agentId === 'cursor') {
            return { displayNameKey: 'agentInput.agent.cursor', cli: { detectKey: 'cursor-agent' } };
        }
        return { displayNameKey: `agent.${agentId}`, cli: { detectKey: agentId } };
    },
}));

function buildOkResult(data: Record<string, unknown>): CapabilityDetectResult {
    return {
        ok: true,
        checkedAt: 1,
        data,
    };
}

function buildState(params: {
    status: 'loaded' | 'error';
    results?: Record<string, CapabilityDetectResult>;
}): MachineCapabilitiesCacheState {
    if (!params.results) {
        return { status: 'error' };
    }

    return {
        status: params.status,
        snapshot: {
            response: {
                protocolVersion: 1,
                results: params.results as unknown as Partial<Record<CapabilityId, CapabilityDetectResult>>,
            },
        },
    };
}

async function renderList(state: MachineCapabilitiesCacheState) {
    return await renderScreen(React.createElement(DetectedClisList, { state }));
}

function findItems(tree: Awaited<ReturnType<typeof renderList>>): ReactTestInstance[] {
    return tree.findAllByType('Item');
}

function findItemByTitle(tree: Awaited<ReturnType<typeof renderList>>, title: string): ReactTestInstance | undefined {
    return findItems(tree).find((node) => node.props.title === title);
}

function subtitleContainsText(value: unknown, expectedText: string): boolean {
    if (typeof value === 'string') return value === expectedText;
    if (React.isValidElement<{ children?: unknown }>(value)) {
        const child = value.props?.children;
        if (typeof child === 'string') return child === expectedText;
        if (Array.isArray(child)) return child.some((entry) => subtitleContainsText(entry, expectedText));
    }
    return false;
}

describe('DetectedClisList', () => {
    it('renders the last known snapshot when refresh fails and suppresses unknown capability keys', async () => {
        const tree = await renderList(buildState({
            status: 'error',
            results: {
                'cli.claude': buildOkResult({ available: true, version: 'v1.0.0', resolvedPath: '/usr/bin/claude' }),
                'cli.codex': buildOkResult({ available: true, version: '1.2.3', resolvedPath: '/usr/bin/codex' }),
                'cli.cursor': buildOkResult({ available: true, version: '1.0.0', resolvedPath: '/usr/bin/cursor-agent' }),
                'tool.tmux': buildOkResult({ available: false }),
                'tool.unknown-custom': buildOkResult({ available: true }),
            },
        }));

        const titles = findItems(tree).map((node) => node.props.title);
        expect(titles).toEqual(expect.arrayContaining(['agentInput.agent.claude', 'agentInput.agent.codex', 'agentInput.agent.cursor', 'tmux']));
        expect(titles).not.toContain('machine.detectedCliUnknown');
        expect(titles).not.toContain('tool.unknown-custom');
    });

    it('shows unknown status row when in error state without a snapshot', async () => {
        const tree = await renderList(buildState({ status: 'error' }));
        const titles = findItems(tree).map((node) => node.props.title);
        expect(titles).toEqual(['machine.detectedCliUnknown']);
    });

    it('renders mixed availability states from loaded snapshot', async () => {
        const tree = await renderList(buildState({
            status: 'loaded',
            results: {
                'cli.claude': buildOkResult({ available: true, version: '1.0.0', resolvedPath: '/usr/bin/claude' }),
                'cli.codex': buildOkResult({ available: true }),
                'cli.cursor': buildOkResult({ available: true, version: '1.0.0', resolvedPath: '/usr/bin/cursor-agent' }),
                'tool.tmux': buildOkResult({ available: false }),
            },
        }));

        const claudeItem = findItemByTitle(tree, 'agentInput.agent.claude');
        const codexItem = findItemByTitle(tree, 'agentInput.agent.codex');
        const cursorItem = findItemByTitle(tree, 'agentInput.agent.cursor');
        const tmuxItem = findItemByTitle(tree, 'tmux');

        expect(claudeItem).toBeTruthy();
        expect(codexItem).toBeTruthy();
        expect(cursorItem).toBeTruthy();
        expect(tmuxItem).toBeTruthy();
        for (const item of [claudeItem, codexItem, cursorItem, tmuxItem]) {
            expect(item?.findAll((node) => String(node.type) === 'Path').length).toBeGreaterThan(0);
        }
        expect(subtitleContainsText(cursorItem?.props.subtitle, '/usr/bin/cursor-agent')).toBe(true);
        expect(subtitleContainsText(codexItem?.props.subtitle, 'machine.detectedCliUnknown')).toBe(true);
        expect(subtitleContainsText(tmuxItem?.props.subtitle, 'machine.detectedCliNotDetected')).toBe(true);
    });
});
