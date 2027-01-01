import { createSideChatPresentation } from '@/components/sessions/sideChat/sideChatPresentation';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { describe, expect, it, vi } from 'vitest';
import { TriagePrepareReviewWorkspaceResultV1Schema } from '@happier-dev/triage-protocol/v1';
import type {
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';

import { createPluginOpenNewSessionHostApiHandler, createPluginOpenSideChatHostApiHandler } from './pluginOpenNewSessionHostApi';

const { showReview } = vi.hoisted(() => ({ showReview: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { show: showReview, hide() {} } }));

const triageCaller = { pluginId: 'happier.triage', contributionLocalId: 'triage-app' } as const;

const accountLifetime = Object.freeze({
    scope: Object.freeze({ serverId: 'server-a', accountId: 'account-a' }),
    isCurrent: () => true,
    onRetire: () => Object.freeze({ dispose() {} }),
});

function request(payload: PluginUiJsonValueV1): PluginUiHostApiRequestEnvelopeV1 {
    return {
        version: 1 as const,
        method: 'openNewSession' as const,
        payload,
        requestId: 'request-1',
        surface: {
            pluginId: 'happier.triage',
            contributionId: 'triage-app',
            surfaceId: 'surfacePlacement:happier.triage:triage-app',
            placement: 'appSurface' as const,
            platform: 'web' as const,
            channel: 'internal' as const,
            resourceScope: [],
            diagnostics: [],
        },
    };
}

const operation = {
    point: { pointId: 'triage-sources', protocol: { id: 'triage-sources', version: 1 } },
    contributor: {
        pluginId: 'happier.scm.github',
        contributionId: 'github',
        occurrenceId: 'github-generation-1',
        sourceCustody: { kind: 'development' as const, registeredRootId: 'github-root' },
    },
    role: 'prepareReviewWorkspace',
    action: { pluginId: 'happier.scm.github', localId: 'prepare-review-workspace' },
} as const;

const selected = {
    kind: 'submitted' as const,
    action: operation.action,
    input: { repository: 'happier-dev/happier' },
    selection: {
        target: {
            pluginId: 'happier.triage',
            sourceCustody: { kind: 'development' as const, registeredRootId: 'triage-root' },
        },
        point: operation.point,
        contributor: {
            pluginId: operation.contributor.pluginId,
            contributionId: operation.contributor.contributionId,
            sourceCustody: operation.contributor.sourceCustody,
        },
    },
    connectedAccount: { kind: 'none' as const },
    presentation: {
        connectedAccountLabel: null,
        machineDisplayName: 'Development Mac',
    },
};

const executeSelectedOperation = vi.fn(async () => ({
    kind: 'prepared',
    repositoryPath: '/workspaces/happier-review',
} as const));

describe('openNewSession Host API producer', () => {
    it('opens the existing Review composer with the selected Project and Focus', async () => {
        const openNewSession = vi.fn(async () => ({ kind: 'opened' as const, dataId: 'handoff-1', draftId: 'draft-1' }));
        const handler = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller, accountLifetime, isCurrent: () => true, executeSelectedOperation, openNewSession,
        });
        const placement = { kind: 'exactTarget', serverId: 'server-a', machineId: 'machine-2', directory: '/ledger' };
        const payload = { exploreApp: { workspaceId: 'project-2' }, prompt: 'Check the sale flow.', placement };

        showReview.mockReturnValueOnce('review-sheet').mockReturnValueOnce('');
        await expect(handler(request(payload))).resolves.toBeNull();
        expect(showReview).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({
                sessionId: null, serverId: 'server-a',
                workspace: { machineId: 'machine-2', cwd: '/ledger', workspaceId: 'project-2' },
                draft: expect.objectContaining({
                    scope: 'repository', cwd: '/ledger', instructions: 'Check the sale flow.',
                    steps: [expect.objectContaining({ kind: 'try', tryIt: expect.objectContaining({ exploreApp: true }) })],
                }),
            }),
        }));
        await expect(handler(request(payload))).resolves.toMatchObject({
            code: 'unavailable', diagnostics: ['review_composer_unavailable'],
        });
        await expect(handler(request({ ...payload, placement: { ...placement, serverId: 'server-b' } })))
            .resolves.toMatchObject({ code: 'unavailable' });
        expect(openNewSession).not.toHaveBeenCalled();
    });

    it.each([
        { kind: 'unavailable', reason: 'account' },
        { kind: 'unavailable', reason: 'scmResolver' },
        { kind: 'refused', reason: 'observedHeadMoved' },
    ] as const)('retains the preparation owner $kind/$reason diagnostics without navigating', async (result) => {
        const openNewSession = vi.fn(async () => ({ kind: 'opened' as const, dataId: 'handoff-1', draftId: 'draft-1' }));
        const handler = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller, accountLifetime, isCurrent: () => true,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            // Preserve the real contribution result contract at the transport boundary.
            executeSelectedOperation: async () => TriagePrepareReviewWorkspaceResultV1Schema.parse(result),
            openNewSession,
        });

        await expect(handler(request({ checkoutIntent: 'preparedReviewWorkspace' }), {
            targetedOperation: operation, selectedActionInput: selected,
        })).resolves.toEqual({ code: 'unavailable', diagnostics: [result.kind, result.reason] });
        expect(openNewSession).not.toHaveBeenCalled();
    });

    it('retains the preparation owner workspaceRequired reason without navigating', async () => {
        const openNewSession = vi.fn(async () => ({ kind: 'opened' as const, dataId: 'handoff-1', draftId: 'draft-1' }));
        const handler = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller, accountLifetime, isCurrent: () => true,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            // The selected operation is a transport boundary; its typed refusal is not a navigation failure.
            executeSelectedOperation: async () => ({ kind: 'workspaceRequired' }),
            openNewSession,
        });
        await expect(handler(request({ checkoutIntent: 'preparedReviewWorkspace' }), {
            targetedOperation: operation, selectedActionInput: selected,
        })).resolves.toEqual({ code: 'unavailable', diagnostics: ['workspaceRequired'] });
        expect(openNewSession).not.toHaveBeenCalled();
    });
    it('attributes the bound plugin contribution and Account scope and settles with JSON null', async () => {
        const openNewSession = vi.fn(async () => ({ kind: 'opened' as const, dataId: 'handoff-1', draftId: 'draft-1' }));
        const handler = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller,
            accountLifetime,
            isCurrent: () => true,
            executeSelectedOperation,
            openNewSession,
        });

        await expect(handler(request({ prompt: 'Repair CI' }))).resolves.toBeNull();
        expect(openNewSession).toHaveBeenCalledWith(expect.objectContaining({
            seed: { prompt: 'Repair CI' },
            ...triageCaller,
            scope: accountLifetime.scope,
        }));
    });

    it('materializes the exact selected operation before opening on its exact machine', async () => {
        const openNewSession = vi.fn(async () => ({ kind: 'opened' as const, dataId: 'handoff-1', draftId: 'draft-1' }));
        const handler = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller,
            accountLifetime,
            isCurrent: () => true,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            executeSelectedOperation,
            openNewSession,
        });

        await expect(handler(
            request({ checkoutIntent: 'preparedReviewWorkspace', prompt: 'Review this' }),
            { targetedOperation: operation, selectedActionInput: selected },
        )).resolves.toBeNull();
        expect(executeSelectedOperation).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'executeAction',
                payload: { action: operation.action, input: selected.input },
            }),
            expect.objectContaining({
                targetedOperation: operation,
                selectedActionInput: selected,
            }),
        );
        expect(openNewSession).toHaveBeenCalledWith(expect.objectContaining({
            seed: {
                checkoutIntent: 'reuseWorkspace',
                prompt: 'Review this',
                placement: {
                    kind: 'exactTarget',
                    serverId: 'server-a',
                    machineId: 'machine-a',
                    directory: '/workspaces/happier-review',
                },
            },
        }));
    });

    it('refuses retired, malformed, stale-target, failed and cancelled preparation before navigation', async () => {
        const openNewSession = vi.fn(async () => ({ kind: 'opened' as const, dataId: 'handoff-1', draftId: 'draft-1' }));
        const stale = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller,
            accountLifetime: { ...accountLifetime, isCurrent: () => false },
            isCurrent: () => true,
            executeSelectedOperation,
            openNewSession,
        });
        await expect(stale(request({ prompt: 'Repair CI' }))).resolves.toEqual({
            code: 'stale_surface',
            diagnostics: ['open_new_session_aborted'],
        });

        const handler = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller,
            accountLifetime,
            isCurrent: () => true,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            executeSelectedOperation,
            openNewSession,
        });
        await expect(handler(request({ prompt: { text: 'old', mode: 'append' } }))).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['open_new_session_request_invalid'],
        });
        await expect(handler(request({
            checkoutIntent: 'preparedReviewWorkspace',
            placement: {
                kind: 'exactTarget',
                serverId: 'server-a',
                machineId: 'machine-b',
            },
        }), { targetedOperation: operation, selectedActionInput: selected })).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['workspaceMismatch'],
        });
        expect(openNewSession).not.toHaveBeenCalled();

        const failed = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller,
            accountLifetime,
            isCurrent: () => true,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            executeSelectedOperation: async () => ({ kind: 'workspaceMismatch' }),
            openNewSession,
        });
        await expect(failed(
            request({ checkoutIntent: 'preparedReviewWorkspace' }),
            { targetedOperation: operation, selectedActionInput: selected },
        )).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['workspaceMismatch'],
        });
        expect(openNewSession).not.toHaveBeenCalled();

        const controller = new AbortController();
        const cancelled = createPluginOpenNewSessionHostApiHandler({
            ...triageCaller,
            accountLifetime,
            isCurrent: () => true,
            executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
            executeSelectedOperation: async () => {
                controller.abort();
                return { kind: 'prepared', repositoryPath: '/workspaces/late' };
            },
            openNewSession,
        });
        await expect(cancelled(
            request({ checkoutIntent: 'preparedReviewWorkspace' }),
            { signal: controller.signal, targetedOperation: operation, selectedActionInput: selected },
        )).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['open_new_session_aborted'],
        });
        expect(openNewSession).not.toHaveBeenCalled();
    });
});

it.each([
    // The window is on screen; it offers to take over the page itself.
    { reason: 'route_claim_refused', opened: true },
    { reason: 'side_chat_target_unavailable', opened: false },
] as const)('waits for the exact Side Chat result and carries only a failed open to the plugin ($reason)', async ({ reason, opened }) => {
    const pending = createDeferred<{ status: 'unavailable'; reason: typeof reason }>();
    const handler = createPluginOpenSideChatHostApiHandler({
        ...triageCaller, accountLifetime, isCurrent: () => true, readRecordRef: () => undefined,
        sideChat: { serverId: accountLifetime.scope.serverId, open: () => pending.promise,
            openDraft: () => false, toggleSwitcher() {} },
    });
    const result = handler({ ...request({ kind: 'existing', serverId: 'server-a', sessionId: 'exact' }), method: 'openSideChat' });
    pending.resolve({ status: 'unavailable', reason });
    if (opened) expect(await result).toBeNull();
    else expect(await result).toMatchObject({ code: 'unavailable', diagnostics: [reason] });
});

it('pins an explicit Work independently of the currently published record', async () => {
    const current = { kind: 'design-work', id: 'another-work' };
    const selected = { kind: 'design-work', id: 'chosen-work' };
    const presentation = createSideChatPresentation(accountLifetime.scope.serverId, false);
    const open = vi.fn(async (target: Parameters<typeof presentation.open>[0], record?: typeof selected) => {
        presentation.open(target, record);
        return { status: 'applied' as const };
    });
    const handler = createPluginOpenSideChatHostApiHandler({
        ...triageCaller, accountLifetime, isCurrent: () => true, readRecordRef: () => current,
        sideChat: { serverId: accountLifetime.scope.serverId, open, presentation, openDraft: () => false, toggleSwitcher() {} },
    });
    const target = { serverId: 'server-a', sessionId: 'refinement' };
    const present = (record?: typeof selected) => handler({
        ...request({ kind: 'existing', ...target, ...(record ? { record } : {}) }), method: 'openSideChat',
    });
    await expect(present(selected)).resolves.toBeNull();
    await expect(present()).resolves.toBeNull();
    expect(open.mock.calls).toEqual([
        [target, selected, expect.any(Function)],
        [target, current, expect.any(Function)],
    ]);
});
