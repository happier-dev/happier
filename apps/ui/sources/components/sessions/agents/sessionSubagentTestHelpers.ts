import * as React from 'react';
import { vi } from 'vitest';

import type { SessionAgentActivityRow } from '@/components/sessions/agents/presentation/sessionAgentActivityRows';
import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';

type SessionSubagentModuleFactory = () => unknown | Promise<unknown>;

type InstallSessionSubagentCommonModuleMocksOptions = Readonly<{
    icons?: SessionSubagentModuleFactory;
    modal?: SessionSubagentModuleFactory;
    reactNative?: SessionSubagentModuleFactory;
    storage?: SessionSubagentModuleFactory;
    text?: SessionSubagentModuleFactory;
    unistyles?: SessionSubagentModuleFactory;
}>;

const sessionSubagentModuleState = vi.hoisted(() => ({
    options: {
        icons: undefined as SessionSubagentModuleFactory | undefined,
        modal: undefined as SessionSubagentModuleFactory | undefined,
        reactNative: undefined as SessionSubagentModuleFactory | undefined,
        storage: undefined as SessionSubagentModuleFactory | undefined,
        unistyles: undefined as SessionSubagentModuleFactory | undefined,
    },
}));

vi.mock('react-native', async () => {
    const activeOptions = sessionSubagentModuleState.options;
    if (activeOptions.reactNative) {
        return await activeOptions.reactNative();
    }

    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const activeOptions = sessionSubagentModuleState.options;
    if (activeOptions.unistyles) {
        return await activeOptions.unistyles();
    }

    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => {
    const activeOptions = sessionSubagentModuleState.options;
    if (activeOptions.icons) {
        return await activeOptions.icons();
    }

    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/components/ui/text/Text', () => ({
    Text: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('Text', props, children),
    TextInput: 'TextInput',
}));

vi.mock('@/modal', async () => {
    const activeOptions = sessionSubagentModuleState.options;
    if (activeOptions.modal) {
        return await activeOptions.modal();
    }

    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const activeOptions = sessionSubagentModuleState.options;
    if (activeOptions.storage) {
        return await activeOptions.storage();
    }

    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    const { useSessionListRowAndDetailSelector } = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return createStorageModuleStub({ useSessionListRowAndDetailSelector });
});

export function installSessionSubagentCommonModuleMocks(
    options: InstallSessionSubagentCommonModuleMocksOptions = {},
) {
    sessionSubagentModuleState.options = {
        icons: options.icons,
        modal: options.modal,
        reactNative: options.reactNative,
        storage: options.storage,
        unistyles: options.unistyles,
    };

    vi.doMock('@/text', async () => {
        if (options.text) {
            return await options.text();
        }

        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    });
}

/**
 * Pair a locally derived subagent with the merged entry a roster host would render it from.
 *
 * Hosts render from the pair, so a test that only has a `SessionSubagent` needs the canonical
 * entry beside it. Status and attention default to the values the merge would produce for a row
 * with no observed prompt; a case that is about attention passes `attentionKinds` explicitly.
 */
export function createSessionAgentActivityRowForTest(
    subagent: SessionSubagent,
    overrides?: Partial<AgentActivityEntry>,
): SessionAgentActivityRow {
    return {
        subagent,
        entry: {
            id: subagent.id,
            kind: subagent.kind === 'agent_team_member' ? 'agent_team_member' : 'execution_run',
            status: subagent.status === 'running' ? 'running' : 'succeeded',
            title: subagent.display.title,
            metaDetail: subagent.display.subtitle ?? null,
            startedAtMs: null,
            endedAtMs: null,
            provenance: 'local',
            detailState: 'loaded',
            parentId: null,
            runId: subagent.runRef?.runId ?? null,
            sidechainId: subagent.transcript.sidechainId ?? null,
            subagentId: subagent.id,
            attentionKinds: [],
            ...overrides,
        },
    };
}

export function createUnloadedRunHelperForTest() {
    return createSessionAgentActivityRowForTest({
        id: 'subagent:helper',
        kind: 'subagent_sidechain',
        status: 'running',
        display: { title: 'Find examples' },
        transcript: {},
        recipient: null,
        capabilities: { canOpen: false, canSend: false, canStop: false, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: false },
        timestamps: {},
    }, { kind: 'subagent', detailState: 'unloaded', subagentId: null, runId: 'run_parent', parentId: 'execution_run:run_parent' });
}
