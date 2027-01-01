import { describe, expect, it, vi } from 'vitest';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';

import { workflowStepPromptLabel } from '@happier-dev/protocol/workflows';
import { workflowBlockCardName, workflowBlockCardSubtitle, workflowBlockReferenceLabel, workflowDefinitionPromptTitle, workflowFailingStepName } from './workflowBlockLabel';
import { t } from '@/text';

const AGENT_TARGET = {
    kind: 'agent' as const,
    identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
};

describe('workflowBlockLabel', () => {
    it('never calls a Wait that only its date ends a wait for you', () => {
        const wait = { kind: 'wait' as const, id: 'pause', waitEndsAt: '2035-02-04T09:00:00.000Z', document: { text: '', references: [], attachments: [] } };
        expect(workflowBlockReferenceLabel(wait)).toBe(t('workflows.page.blocks.waitTitle'));
        expect(workflowBlockReferenceLabel({ ...wait, dateOnly: true })).toBe(t('workflows.page.blocks.waitDateTitle'));
    });

    it('shows the saved chip label in a prompt-derived card name', () => {
        const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
        const token = formatInlineReferenceTokenV1({ label: 'Previous draft', ref });
        const block = { kind: 'step' as const, id: 'review', document: {
            text: `Check ${token}\nContinue.`,
            references: [{ kind: MENTION_KIND_V1.workflowInput, ref, token, label: 'Release notes' }], attachments: [],
        }, input: [{ kind: 'result' as const, producer: { blockId: 'draft', scope: { kind: 'current' as const } }, path: [] }],
        result: { kind: 'text' as const } };
        expect(workflowBlockCardName(block)).toBe('Check Release notes');
    });

    it('uses an authored name before kind, prompt or catalog labels and falls back when blank', () => {
        const block = { kind: 'step' as const, id: 'inspect', document: { text: 'Prompt body', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } };
        expect(workflowBlockReferenceLabel({ ...block, name: '  Inspect the change  ' })).toBe('Inspect the change');
        expect(workflowBlockReferenceLabel({ ...block, name: '   ' })).toBe(t('workflows.editor.addStep'));
        expect(workflowBlockReferenceLabel({ kind: 'code', id: 'read', code: 'return 1;', input: [] })).toBe(t('workflows.page.blocks.codeTitle'));
        expect(workflowBlockReferenceLabel({ kind: 'finish', id: 'done', outcome: 'no_work' })).toBe(t('workflows.page.blocks.finishTitle'));
        expect(workflowBlockReferenceLabel({ kind: 'action', id: 'notify', name: 'Announce it', actionId: 'notifications.notify_me', input: {} })).toBe('Announce it');
        expect(workflowBlockReferenceLabel({ kind: 'loop', id: 'keep', name: 'Keep going', body: [], repetition: { kind: 'count', count: { kind: 'literal', value: 2 } } })).toBe('Keep going');
    });
    it('says what the repetition of a suite with browser sizes stands for, and leaves other items alone', () => {
        const phone = { name: 'Phone', emulation: { kind: 'custom', width: 412, height: 839 } };
        const label = (value: JsonValue[]) => workflowBlockReferenceLabel({ kind: 'loop', id: 'sizes', body: [],
            repetition: { kind: 'items', items: { kind: 'literal', value }, execution: 'parallel', failurePolicy: 'collect_outcomes' } });
        expect(label([phone])).toBe(t('workflowSuites.sizes.each'));
        expect(label([phone, { name: 'Ada' }])).toBe(t('workflows.loop.modeItems'));
        expect(label([])).toBe(t('workflows.loop.modeItems'));
    });
    it('names document blocks by their human kind rather than opaque ids or a clipped prompt', () => {
        expect(workflowBlockReferenceLabel({ kind: 'step', id: 'action-1', document: {
            text: 'Check the supplied goal and most recent turn. Return progress with evidence rather than guessing.',
            references: [], attachments: [],
        }, input: [], result: { kind: 'text' } })).toBe(t('workflows.editor.addStep'));
        expect(workflowBlockReferenceLabel({ kind: 'if', id: 'condition-2', when: { kind: 'exists', value: { kind: 'literal', value: true } }, then: [], otherwise: [] }))
            .toBe(t('workflows.editor.addIf'));
        expect(workflowBlockReferenceLabel({ kind: 'loop', id: 'loop-1', body: [], repetition: { kind: 'count', count: { kind: 'literal', value: 2 } } }))
            .toBe(t('workflows.editor.addLoop'));
    });
    it('says under a card what a wait with choices waits for and which workflow a step calls', () => {
        const document = { text: 'Post it?', references: [], attachments: [] };
        const wait = { kind: 'wait' as const, id: 'ask', name: 'Ask before posting', document };
        const choices = [{ id: 'post', label: 'Post' }, { id: 'stop', label: 'Stop' }];
        expect(workflowBlockCardSubtitle({ ...wait, choices, waitKind: 'Plan review' }, 'Ask before posting'))
            .toBe(`${t('workflows.review.waitsForChoice')} · Plan review`);
        expect(workflowBlockCardSubtitle({ ...wait, choices }, 'Ask before posting')).toBe(t('workflows.review.waitsForChoice'));
        // A plain wait asks for no choice.
        expect(workflowBlockCardSubtitle(wait, 'Ask before posting')).toBe(t('workflows.page.blocks.waitTitle'));

        const call = { kind: 'workflow' as const, id: 'call', workflowRef: 'builtin:plan-with-a-panel', input: {} };
        const called = workflowBlockReferenceLabel(call);
        expect(workflowBlockCardSubtitle({ ...call, name: 'Plan it' }, 'Plan it')).toBe(`${t('workflows.page.blocks.menuRun')} · ${called}`);
        expect(workflowBlockCardSubtitle(call, called)).toBe(t('workflows.page.blocks.menuRun'));
    });
    it('derives a frozen definition title only from its first authored prompt in reading order', () => {
        const step = {
            kind: 'step' as const,
            id: 'analyze',
            document: { text: '\n  Review the release changes  \nmore detail', references: [], attachments: [] },
            input: [],
            result: { kind: 'text' as const },
        };
        const definition: WorkflowDefinitionV1 = {
            version: 1,
            inputs: [],
            defaults: { agentTarget: AGENT_TARGET },
            blocks: [{
                kind: 'parallel',
                id: 'parallel',
                failurePolicy: 'fail_stop',
                branches: [{
                    id: 'first',
                    blocks: [step],
                }],
            }],
        };

        expect(workflowDefinitionPromptTitle(definition)).toBe('Review the release changes');
        expect(workflowStepPromptLabel(step)).toBe('Review the release changes');
        // Code and Finish hold no steps: the title reads past them to the first prompt, or has none.
        const code = { kind: 'code' as const, id: 'read', code: 'return 1;', input: [] };
        const finish = { kind: 'finish' as const, id: 'done', outcome: 'no_work' as const };
        expect(workflowDefinitionPromptTitle({ ...definition, blocks: [code, step] })).toBe('Review the release changes');
        expect(workflowDefinitionPromptTitle({ ...definition, blocks: [code, finish] })).toBeNull();
    });

    it('resolves single Action block and failing-step labels via findActionSpec without scanning listActionSpecs', async () => {
        const specsMod = await import('@happier-dev/protocol/actions/actionSpecs');
        const listSpy = vi.spyOn(specsMod, 'listActionSpecs');
        try {
            expect(workflowBlockReferenceLabel({ kind: 'action', id: 'a1', actionId: 'notifications.notify_me', input: {} }))
                .toBe('Notify me');
            expect(workflowBlockReferenceLabel({ kind: 'action', id: 'a2', actionId: 'unknown.action.id', input: {} }))
                .toBe(t('workflows.page.blocks.menuAction'));
            expect(workflowFailingStepName({ kind: 'action', actionId: 'notifications.notify_me' }))
                .toBe('Notify me');
            expect(workflowFailingStepName({ kind: 'action', actionId: 'unknown.action.id' }))
                .toBe(t('workflows.page.blocks.menuAction'));
            expect(listSpy).not.toHaveBeenCalled();
        } finally {
            listSpy.mockRestore();
        }
    });
});
