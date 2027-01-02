// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';

import { SessionSubagentGroup } from './SessionSubagentGroup';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

const LONG_KIND = 'looks-through-every-letter-and-card-of-the-last-two-years';

function helper(status: AgentActivityEntry['status'], kind: string): SessionAgentActivityRow {
    const subagent: SessionSubagent = {
        id: 'helper', kind: 'subagent_sidechain', status: 'running',
        display: { title: 'Wipe the counters', providerLabel: 'Claude', subtitle: kind },
        transcript: {}, recipient: null,
        capabilities: { canOpen: true, canSend: false, canStop: false, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: false },
        timestamps: {},
    };
    const now = Date.now();
    return { subagent, entry: {
        id: subagent.id, kind: 'subagent', status, title: subagent.display.title, metaDetail: kind, provenance: 'local', detailState: 'loaded',
        startedAtMs: now - 900_000, endedAtMs: status === 'running' ? null : now - 600_000,
        parentId: null, runId: null, sidechainId: null, subagentId: subagent.id, attentionKinds: [],
    } };
}

describe('how a helper stands in a narrow list', () => {
    it.each([
        // Work beside the chat, and a phone: what the row has beside its own "…".
        ['cancelled', 'Stopped', 300, 'general-purpose'],
        ['unknown', 'Unknown', 300, LONG_KIND],
        ['timedOut', 'Timed out', 320, LONG_KIND],
        ['running', /^( · )?15:0\d$/, 300, LONG_KIND],
    ] as const)('says %s whole, however long the rest is', async (status, word, width, kind) => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<View style={{ width }}><SessionSubagentGroup sessionId="s1" label={null} rows={[helper(status, kind)]}
            activityPreviewById={new Map()} onOpenPreview={vi.fn()} readFullPress={() => null} /></View>));
        const layout = await measureWebLayout(host, { viewport: { width: 400, height: 300 }, settle: replay => act(replay) });
        const row = layout.rect('session-subagent-row:helper');
        const state = layout.rect(status === 'running' ? 'session-subagent-summary:helper:elapsed' : 'session-subagent-summary:helper:state:label');
        const facts = layout.rect('session-subagent-summary:helper:facts');
        expect(state.text).toMatch(word);
        expect(state.clipped ?? false).toBe(false);
        expect(state.height).toBeLessThanOrEqual(21);
        expect(state.right).toBeLessThanOrEqual(row.right + 0.5);
        // The facts end before it where both stand on one line.
        if (state.top < facts.bottom - 4 && state.bottom > facts.top + 4) expect(facts.right).toBeLessThanOrEqual(state.left + 0.5);
        expect(row.height).toBeLessThanOrEqual(54);
    }, 120_000);
});
