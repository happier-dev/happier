import * as React from 'react';
import { Platform } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { act, flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { ExecutionRunRow } from './ExecutionRunRow';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { ExecutionRunSetupAnswerNotice } from './ExecutionRunSetupAnswerNotice';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({ storage: { getState: () => ({ settingsScope: null, settings: {} }) } });
});
vi.mock('@/components/ui/text/Text', async () => {
    const ReactModule = await import('react');
    return { Text: (props: any) => ReactModule.createElement('Text', props, props.children) };
});

const run = {
    runId: 'run_1',
    intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    status: 'running',
    display: { title: 'Reviewer A' },
} as const;

async function renderRow(onPress?: () => void) {
    return renderScreen(React.createElement(ExecutionRunRow, { run: run as any, onPress }));
}

describe('ExecutionRunRow', () => {
    it.each(['completed', 'failed'] as const)('shows who could approve the last %s kept turn', async state => {
        const error = {
            code: 'execution_run_tool_refused',
            refusedTool: { name: 'Bash', readOnly: false, reasonCode: 'execution_run_interaction_unavailable' },
        };
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, inputTurns: {
            occurrenceId: 'occurrence-1', last: { turnId: 'turn-1', inputIds: ['input-1'], state, error },
        } }} />);
        expect(screen.getTextContent()).toContain('runs.runDetails.toolApprovalUnavailableNamed');
        standardCleanup();
    });

    it('says why an Agent stopped while keeping the Run marked Succeeded', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'succeeded', error: {
            code: 'codex_output_limit',
        } }} />);
        expect(screen.getTextContent()).toContain('session.runtimeFailure.outputLimit');
        expect(screen.getTextContent()).toContain('sessionAgentActivity.status.succeeded');
        standardCleanup();
    });

    it.each([
        { code: 'coderabbit_rate_limit' },
        { code: 'execution_run_transcript_custody_unavailable', message: 'Stable execution-run transcript fact was not admitted to durable custody' },
    ])('keeps a succeeded Run readable when $code has no person-facing notice', async error => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'succeeded', error }} />);

        expect(screen.getTextContent()).toContain('sessionAgentActivity.status.succeeded');
        expect(screen.getTextContent()).not.toContain(error.message ?? error.code);
        standardCleanup();
    });

    it('says what a Run waits for, and offers the answer only to the person who holds the question', async () => {
        const waiting = { ...run, waitingFor: 'project_setup_answer' } as const;
        const view = <><ExecutionRunRow run={waiting} serverId="home" /><ExecutionRunSetupAnswerNotice runId="run_1" serverId="home" /></>;
        const screen = await renderScreen(view);
        expect(screen.getTextContent()).toContain('sessionAgentActivity.setupWait.someone');
        expect(screen.findAllByTestId('execution-run-setup-answer')).toHaveLength(0);
        await act(async () => actionOperationStore.mergeSnapshots({ serverId: 'home', snapshots: [{ version: 1, operationId: 'run_1', revision: 1,
            actionId: 'execution.run.start', state: 'running', scope: { accountId: 'me', machineId: 'm1' }, title: 'Start execution run',
            createdAt: 1, startedAt: 1, cancellation: 'supported', setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required',
                reviewedEffectDigest: 'effect', reviewedEffect: {} } }] }));
        expect(screen.getTextContent()).toContain('sessionAgentActivity.setupWait.you');
        expect(screen.getTextContent()).not.toContain('sessionAgentActivity.setupWait.someone');
        expect(screen.findAllByTestId('execution-run-setup-answer').length).toBeGreaterThan(0);
        await act(async () => actionOperationStore.reset());
        standardCleanup();
    });

    it('shows the host-resolved provenance and model in the existing subtitle while retaining operational facts', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run,
            resolvedSelection: { source: 'inherited', modelId: 'applied-model', connectedServices: null },
        }} subtitle="Run run_1 · PID 123" />);
        expect(screen.getTextContent()).toContain('runPage.menu.selectionInherited · applied-model');
        expect(screen.getTextContent()).toContain('Run run_1 · PID 123');
        standardCleanup();
    });

    it.each([undefined, 'server-1'])('names the effort the Run started with (Home %s)', async serverId => {
        const screen = await renderScreen(<ExecutionRunRow serverId={serverId} run={{ ...run,
            resolvedSelection: { source: 'inherited', modelId: 'applied-model', connectedServices: null },
            requestedConfiguration: { modelId: 'applied-model', reasoningEffort: 'low' },
        }} />);
        expect(screen.getTextContent()).toContain('applied-model · Low');
        standardCleanup();
    });

    it('shows a computer Run waiting for approval after a turn has started', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, turnInFlight: true, attentionKinds: ['permission'] }} />);
        expect(screen.getTextContent()).toContain('sessionAgentActivity.attention.permission');
        standardCleanup();
    });

    it('shows a Run paused until its usage limit resets', async () => {
        const usageLimitRecovery = ExecutionRunPublicStateSchema.shape.usageLimitRecovery.parse({
            status: 'waiting', reason: 'usage_limit', resetAtMs: 2000, nextCheckAtMs: 2000,
        });
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, turnInFlight: true, usageLimitRecovery }} />);
        expect(screen.getTextContent()).toContain('session.usageLimitRecovery.banner.waitingTitle');
        standardCleanup();
    });

    it('says a failed Run\'s typed cause and reset time instead of only its process facts', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'failed', error: { code: 'usage_limit', runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', occurredAt: Date.now(), code: 'usage_limit', source: 'usage_limit',
            usageLimit: { v: 1, resetAtMs: Date.now() + 60 * 60 * 1000, retryAfterMs: null, quotaScope: 'unknown', recoverability: 'wait' },
            sanitizedPreview: 'Codex usage limit reached' } } }} subtitle="PID 123" />);
        expect(screen.getTextContent()).toContain('session.usageLimitRecovery.banner.title');
        expect(screen.getTextContent()).toContain('usage.board.plans.capacityResets');
        expect(screen.getTextContent()).not.toContain('PID 123');
        standardCleanup();
    });

    // REVIEW-DELTA2 N2: a runtime issue with no known cause still has the presenter's plain summary line, so the row
    // says that line in place of its process facts, as it did before the shared run-failure line was extracted.
    it('says the plain stopped-with-an-error line for a runtime issue with no known cause, never its process facts', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'failed', error: { code: 'unknown_failure', runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1, code: 'unknown_failure', source: 'agent_process_exit',
            sanitizedPreview: '/home/alice/.codex/log: stack trace' } } }} subtitle="PID 123" />);
        expect(screen.getTextContent()).toContain('errors.agentStoppedWithError');
        expect(screen.getTextContent()).not.toContain('PID 123');
        expect(screen.getTextContent()).not.toContain('stack trace');
        standardCleanup();
    });

    it('leads a failed Run\'s line with its cause, so a narrow row ellipsizes the metadata, never the cause', async () => {
        const { Item } = await import('@/components/ui/lists/Item');
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'failed',
            resolvedSelection: { source: 'inherited', modelId: 'applied-model', connectedServices: null },
            error: { code: 'provider_authorization_changed' } }} />);
        const subtitle = String(screen.findAllByType(Item)[0]!.props.subtitle);
        expect(subtitle.startsWith('settingsProviders.errors.accessChangedTitle')).toBe(true);
        expect(subtitle).toContain('applied-model');
        standardCleanup();
    });

    it('says a failed Run\'s cause from its code alone, and names the provider failure, not its instruction', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'failed',
            error: { code: 'provider_authorization_changed' } }} subtitle="PID 123" />);
        expect(screen.getTextContent()).toContain('settingsProviders.errors.accessChangedTitle');
        expect(screen.getTextContent()).not.toContain('accessChangedDescription');
        expect(screen.getTextContent()).not.toContain('PID 123');
        standardCleanup();
    });

    it('names the Run model by its Agent catalog title, not the raw model id', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run,
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            resolvedSelection: { source: 'inherited', modelId: 'claude-haiku-4-5', connectedServices: null },
        }} />);
        expect(screen.getTextContent()).toContain('Haiku 4.5');
        expect(screen.getTextContent()).not.toContain('claude-haiku-4-5');
        standardCleanup();
    });

    it('announces a failed Run cause on the open button', async () => {
        const screen = await renderScreen(<ExecutionRunRow run={{ ...run, status: 'failed',
            error: { code: 'provider_authorization_changed' } }} onPress={() => {}} />);
        const row = screen.tree.root.findAll(node => typeof node.type === 'string'
            && (node.props.role ?? node.props.accessibilityRole) === 'button'
            && node.props.accessibilityHint === 'runs.openRun')[0]!;
        expect(row.props.accessibilityLabel).toContain('Reviewer A');
        expect(row.props.accessibilityLabel).toContain('settingsProviders.errors.accessChangedTitle');
        standardCleanup();
    });

    it('announces an actionable row as a button with its own title and an open hint', async () => {
        const screen = await renderRow(vi.fn());

        const row = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityLabel === 'Reviewer A')[0]!;
        expect(row.props.role ?? row.props.accessibilityRole).toBe('button');
        expect(row.props.accessibilityHint).toBe('runs.openRun');
        standardCleanup();
    });

    // A host's own control (Stop) is a sibling of the row's press target: a button inside a button is
    // invalid markup on the web and steals the row's press.
    it('keeps the host accessory outside the row press target', async () => {
        const screen = await renderScreen(React.createElement(ExecutionRunRow, {
            run: run as any,
            onPress: vi.fn(),
            rightAccessory: React.createElement('button', { 'aria-label': 'Stop run' }),
        }));
        const row = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityLabel === 'Reviewer A')[0]!;
        expect(row.findAll((node) => node.type === 'button')).toHaveLength(0);
        expect(screen.tree.root.findAll((node) => node.type === 'button')).toHaveLength(1);
        standardCleanup();
    });

    // The row is a full-width list row: it keeps its own padded height on every platform and reaches
    // a finger by hit area, never by a drawn minimum.
    it('draws no minimum target size on any platform', async () => {
        const originalPlatform = Platform.OS;
        try {
            for (const platform of ['android', 'ios', 'web'] as const) {
                Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
                const screen = await renderRow(vi.fn());

                const row = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props.accessibilityLabel === 'Reviewer A')[0]!;
                const style = flattenTestStyle(row.props.style);
                expect(style.minWidth).toBeUndefined();
                expect(style.minHeight).toBeUndefined();

                await screen.unmount();
            }
        } finally {
            Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatform });
        }
        standardCleanup();
    });

    /**
     * A row a host did not wire is a read-only summary. Promising a button role would announce an
     * interaction that does not exist.
     */
    it('stays a plain summary without a button role or press target when it is not actionable', async () => {
        const screen = await renderRow(undefined);

        const buttons = screen.tree.root.findAll((node) => typeof node.type === 'string'
            && (node.props.role === 'button' || node.props.accessibilityRole === 'button'));
        expect(buttons).toHaveLength(0);
        expect(screen.getTextContent()).toContain('Reviewer A');
        standardCleanup();
    });

    it('says the run\'s state in the roster\'s words and tone, never the raw wire token', async () => {
        const failed = await renderScreen(React.createElement(ExecutionRunRow, { run: { ...run, status: 'timeout' } as any }));
        const text = failed.getTextContent();
        expect(text).toContain('sessionAgentActivity.status.timedOut');
        expect(text).not.toContain('timeout');
        standardCleanup();

        const crashed = await renderScreen(React.createElement(ExecutionRunRow, { run: { ...run, status: 'failed' } as any }));
        expect(crashed.findByTestId('execution-run-row-status:variant:danger')).not.toBeNull();
        standardCleanup();
    });
});
