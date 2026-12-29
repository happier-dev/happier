import { REVIEW_TRIAGE_SOURCE_V1, reviewTriageLocalRefV1 } from '@happier-dev/triage-protocol/v1';
import type { PluginUiJsonObjectV1 } from '@happier-dev/protocol/plugins/ui';
import { describe, expect, it, vi } from 'vitest';

const modal = vi.hoisted(() => ({
    show: vi.fn((_config: unknown) => 'server-start-draft-modal'),
    hide: vi.fn(),
}));

vi.mock('@/modal', () => ({ Modal: modal }));

import {
    createTriageBulkEntrySessionsController,
    type TriageBulkHostV1,
} from '../../../../../../packages/plugins/triage/src/sessions/bulkEntrySessionsController';
import { testkitLocator } from '../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support';
import { composeSessionServerStartDraft } from './serverStartDraftComposer';
import { presentSessionServerStartDraftComposer } from './serverStartDraftComposerPresentation';

const target = { serverId: 'server-1', machineId: 'machine-1' } as const;
const draft = {
    executionTarget: target,
    directory: '/workspace',
    agentTarget: {
        kind: 'agent',
        identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    },
} as const;

type PresentedProps = Readonly<{
    onResolve: (value: unknown | null) => void;
}>;

function presentedConfig(): Readonly<{
    props: PresentedProps;
    onRequestClose: () => void;
    onHostUnmount: () => void;
}> {
    const config = modal.show.mock.calls.at(-1)?.[0];
    if (!config || typeof config !== 'object') throw new Error('expected Session composer modal');
    const record = config as Readonly<Record<string, unknown>>;
    if (!record.props || typeof record.props !== 'object') throw new Error('expected Session composer props');
    if (typeof record.onRequestClose !== 'function' || typeof record.onHostUnmount !== 'function') {
        throw new Error('expected Session composer lifecycle callbacks');
    }
    return {
        props: record.props as PresentedProps,
        onRequestClose: record.onRequestClose as () => void,
        onHostUnmount: record.onHostUnmount as () => void,
    };
}

describe('Session server-start draft composer presentation', () => {
    it('presents the Session-owned modal and resolves only its draft', async () => {
        const presentation = presentSessionServerStartDraftComposer({
            seed: { directory: '/workspace', agentId: 'claude' },
            target,
            anchor: { kind: 'rect', rect: { left: 12, top: 24, width: 100, height: 30 } },
        });
        const shown = presentedConfig();

        expect(modal.show).toHaveBeenCalledWith(expect.objectContaining({
            closeOnBackdrop: true,
            chrome: expect.objectContaining({ phonePresentation: 'sheet', anchor: expect.objectContaining({ kind: 'rect' }) }),
            props: expect.objectContaining({
                seed: { directory: '/workspace', agentId: 'claude' },
                target,
            }),
        }));
        shown.props.onResolve(draft);

        await expect(presentation.result).resolves.toEqual(draft);
        expect(modal.hide).toHaveBeenCalledWith('server-start-draft-modal');
    });

    it('names the current Review in each one-per-entry placement prompt', async () => {
        const labels = ['Inspect login redirects', 'Check invoice rounding'];
        const prompts: unknown[] = [];
        const owner = createTriageBulkEntrySessionsController({
            version: () => ({ methods: ['selectActionInput'] }),
            executeAction: async (action: string) => {
                if (action === 'projects.list') return { items: [], truncated: false };
                throw new Error(`Unexpected Action: ${action}`);
            },
            selectActionInput: async ({ draft: seed }: { draft?: PluginUiJsonObjectV1 }) => {
                const outcome = await composeSessionServerStartDraft({
                    draft: seed,
                    target,
                    isCurrent: () => true,
                    present(params) {
                        const presentation = presentSessionServerStartDraftComposer(params);
                        const shown = modal.show.mock.calls.at(-1)?.[0] as { chrome?: { subtitle?: string } };
                        prompts.push(shown.chrome?.subtitle);
                        presentedConfig().props.onResolve(prompts.length === 1
                            ? { ...draft, directory: { kind: 'path', path: draft.directory } }
                            : null);
                        return presentation;
                    },
                });
                return outcome.kind === 'submitted' ? { kind: 'serverStartDraft', draft: outcome.draft } : outcome;
            },
        } as unknown as TriageBulkHostV1);
        try {
            owner.getSnapshot().run({
                destination: 'oneSessionPerEntry',
                action: { actionId: 'inspect', label: 'Inspect', enabled: true, appliesTo: ['issue'],
                    profileId: null, workspaceMode: 'reference_only',
                    target: { kind: 'agent', promptInvocationId: null, seededFallbackInstruction: 'Inspect this Review.', delivery: 'send' } },
                entries: labels.map((label, index) => {
                    const key = `review-${index}`;
                    return { key, workflowSubject: 'issue',
                        entryRef: { source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1(key) },
                        sourceInstance: { source: REVIEW_TRIAGE_SOURCE_V1, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
                        display: { locator: testkitLocator({ displayPath: label, webUrl: undefined }), scopeLabel: 'Reviews' }, presentation: { label } };
                }),
            });
            await owner.waitForSettled();
            expect(prompts).toEqual(labels);
        } finally {
            owner.dispose();
        }
    });

    it('maps dismissal and host retirement to cancellation without a draft', async () => {
        const first = presentSessionServerStartDraftComposer({ seed: {}, target });
        presentedConfig().onRequestClose();
        await expect(first.result).resolves.toBeNull();

        const second = presentSessionServerStartDraftComposer({ seed: {}, target });
        presentedConfig().onHostUnmount();
        await expect(second.result).resolves.toBeNull();
    });
});
