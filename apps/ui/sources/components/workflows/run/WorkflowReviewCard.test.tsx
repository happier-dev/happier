import { WORKFLOW_FINAL_REPORT_RESULT_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import * as React from 'react';
import * as Clipboard from 'expo-clipboard';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue} from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowProgressEnvelopeV1} from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowResultContract } from '@happier-dev/protocol/workflows/workflowV1';
import { installBrowserClipboardBoundary, renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { t } from '@/text';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { renderDiscussionContextBlockV1, type DiscussionPromptContextEntryV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { WorkflowReviewCard, WorkflowReviewValue, type WorkflowReviewCardProps, type WorkflowReviewDraft } from './WorkflowReviewCard';
import { VirtualizedList } from '@/components/ui/lists/virtualized';

const resultList = vi.hoisted(() => ({ boundary: null as import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState | null }));
vi.mock('@legendapp/list/react-native', async original => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    const mock = createCapturingLegendListMock({ original: await original<Record<string, unknown>>(), renderItems: true, renderItemLimit: 5 });
    resultList.boundary = mock.state;
    return mock.module;
});

const retireCards: Array<() => Promise<void>> = [];
beforeEach(() => {
    installBrowserClipboardBoundary(async text => { await Clipboard.setStringAsync(text); });
});
afterEach(async () => {
    for (const retire of retireCards.splice(0)) await retire();
    await standardCleanup();
});

// Radix supplies the DOM portal primitives; the modal owner and full-value viewer stay real.
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => {}) }));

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

const contract: WorkflowResultContract = { kind: 'json', schema: { type: 'object', properties: {
    summary: { type: 'string', minLength: 1 }, approved: { type: 'boolean' },
}, required: ['summary', 'approved'] } };
function ReviewCardProvider({ children }: React.PropsWithChildren) {
    return <ModalProvider>{children}</ModalProvider>;
}
function progress(overrides: Partial<WorkflowProgressEnvelopeV1> = {}): WorkflowProgressEnvelopeV1 {
    return { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'review', scope: [] },
        blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'review',
        result: { summary: 'Published', approved: false, retained: { exact: [1, 2] } }, ...overrides };
}
async function mount(extra: Partial<WorkflowReviewCardProps> = {}) {
    const onComplete = vi.fn(async () => {});
    let publish!: (value: WorkflowProgressEnvelopeV1, revision: string) => void;
    let currentDraft: WorkflowReviewDraft | undefined;
    function Host() {
        const [draft, onChangeDraft] = React.useState<WorkflowReviewDraft>();
        currentDraft = draft;
        const [publication, setPublication] = React.useState({ progress: extra.progress ?? progress(), revision: extra.contentRevision ?? '7' });
        const [reading, onChangeReading] = React.useState(() => extra.reading
            ?? { value: publication.progress.result, revision: publication.revision });
        publish = (value, revision) => setPublication({ progress: value, revision });
        return <WorkflowReviewCard contract={contract} waitForYou={false}
            draft={draft} onChangeDraft={onChangeDraft} reading={reading} onChangeReading={onChangeReading} onComplete={onComplete}
            testIDPrefix="review" {...extra} progress={publication.progress} contentRevision={publication.revision} />;
    }
    const screen = await renderScreen(<Host />, { wrapper: ReviewCardProvider });
    retireCards.push(() => screen.update(<></>));
    return { screen, onComplete, readDraft: () => currentDraft,
        publish: async (value: WorkflowProgressEnvelopeV1, revision: string) => { await act(async () => publish(value, revision)); } };
}
async function changeText(screen: Awaited<ReturnType<typeof renderScreen>>, id: string, value: string) {
    await act(async () => { screen.changeTextByTestId(id, value); });
}

describe('WorkflowReviewCard', () => {
    it.each([
        { machineReachable: true, says: 'workflows.review.waitBodyUntil' },
        { machineReachable: false, says: 'workflows.review.waitBodyUntilOffline' },
    ])('says until when a Wait waits, also for a named one (computer reachable: $machineReachable)', async ({ machineReachable, says }) => {
        const waitEndsAt = new Date(Date.now() + 86_400_000).toISOString();
        const { screen } = await mount({ waitForYou: true, machineReachable,
            waitIdentity: { title: 'Read the draft', waitingLabel: 'Waiting for you', prompt: 'Reply before the date' },
            progress: progress({ blockKind: 'wait', result: undefined, wait: { waitEndsAt } }) });
        const text = screen.getTextContent();
        expect(text).toContain(says);
        expect(text).not.toMatch(/waitBody(?!Until)/);
        if (machineReachable) expect(text).not.toContain('waitBodyUntilOffline');
    });

    it('shows a read-only viewer the authored Wait without asking them to continue', async () => {
        const { screen } = await mount({ waitForYou: true, readOnly: true, contract: undefined,
            progress: progress({ blockKind: 'wait', result: undefined }),
            waitIdentity: { prompt: 'Check the release notes.' } });
        expect(screen.findHostByTestId('review-wait-prompt')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('workflows.review.waitBody');
        expect(screen.findAllHostsByTestId('review-use')).toHaveLength(0);
    });

    it('opens the exact wait resource and requires the authored note before accepting the selected choice', async () => {
        const intent = { kind: 'pullRequest', url: 'https://forge.example/acme/repo/pull/42' } as const;
        const onOpenWaitResource = vi.fn(async () => true);
        const { screen, onComplete } = await mount({ waitForYou: true, contract: undefined, onOpenWaitResource,
            progress: progress({ blockKind: 'wait', result: undefined, wait: {
                waitKind: 'Deploy approval', links: [{ label: 'Pull request', intent }],
                choices: [{ id: 'hold', label: 'Hold', description: 'Leave the preview in place', requireNote: true }],
            } }) });
        expect(screen.getTextContent()).toContain('Deploy approval');
        expect(screen.getTextContent()).toContain('Leave the preview in place');
        await screen.pressByTestIdAsync('review-wait-link-0');
        expect(onOpenWaitResource).toHaveBeenCalledWith(intent);
        await screen.pressByTestIdAsync('review-wait-choice-hold');
        expect(screen.findHostByTestId('review-use')?.props.accessibilityState?.disabled).toBe(true);
        await changeText(screen, 'review-wait-note', '  Retest on Monday  ');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: 'hold', note: 'Retest on Monday' });
        await screen.pressByTestIdAsync('review-wait-withdraw');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'withdraw', expectedContentRevision: '7' });
    });

    it('lets the shared viewport mount result rows while preserving the entire list for inspection and copy', async () => {
        const values = Array.from({ length: 500 }, (_, i) => `Result ${i}`);
        const { screen } = await mount({ contract: undefined, progress: progress({ result: values }), readOnly: true });
        expect(resultList.boundary?.props?.data).toHaveLength(500);
        expect(screen.findHostByTestId('review-value-0')).toBeTruthy();
        expect(screen.findHostByTestId('review-value-499')).toBeNull();
        await screen.pressByTestIdAsync('review-copy');
        expect(Clipboard.setStringAsync).toHaveBeenCalledWith(JSON.stringify(values, null, 2));
    });
    it('names the files of a step without their ids and keeps the ids for later steps and for Edit', async () => {
        const words = 'The stock list is ready.\nStock list, version 2 (Artifact 3031dd55-f18f-50de-a9ba-23c9adc4ffdf)\nprices.md: Not kept. The file wasn’t there.';
        const { screen, onComplete } = await mount({ contract: undefined, progress: progress({ result: words }) });
        expect(screen.getTextContent()).toContain('Stock list, version 2');
        expect(screen.getTextContent()).not.toContain('3031dd55');
        expect(screen.getTextContent()).toContain('workflows.review.useFilesBody');
        // This reader doesn't hold the entry: its name, and no way in.
        expect(screen.findAllHostsByTestId('review-files:3031dd55-f18f-50de-a9ba-23c9adc4ffdf')).not.toHaveLength(0);
        await screen.pressByTestIdAsync('review-copy');
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('The stock list is ready.\nStock list, version 2\nprices.md: Not kept. The file wasn’t there.');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7' });
        await screen.pressByTestIdAsync('review-edit');
        expect(screen.findByTestId('review-editor')?.props.value).toBe(words);
        const plain = await mount({ contract: undefined, progress: progress({ result: 'No files.' }) });
        expect(plain.screen.getTextContent()).toContain('workflows.review.useBody');
    });
    it('reads the returned edition from a settled JSON result', async () => {
        const id = '3031dd55-f18f-50de-a9ba-23c9adc4ffdf';
        const words = `The stock list is ready.\nStock list, version 2 (Artifact ${id})`;
        const { screen } = await mount({
            contract: { kind: 'json', schema: { type: 'object', properties: { [WORKFLOW_FINAL_REPORT_RESULT_V1]: { type: 'object' } } } },
            progress: progress({ result: { [WORKFLOW_FINAL_REPORT_RESULT_V1]: words, continuationRevision: 'b'.repeat(40) } }),
            readOnly: true, lifecycle: 'completed',
        });
        expect(screen.findByTestId('review-value')).not.toBeNull();
        expect(screen.getTextContent()).toContain('The stock list is ready.');
        expect(screen.getTextContent()).toContain('Stock list, version 2');
        expect(screen.getTextContent()).not.toContain(id);
        expect(screen.findAllHostsByTestId(`review-files:${id}`)).not.toHaveLength(0);
    });

    it('retains intermediate decimal text in the invocation draft across a remount', async () => {
        const numeric: WorkflowResultContract = { kind: 'json', schema: { type: 'object', properties: { amount: { type: 'number' } }, required: ['amount'] } };
        const { screen, readDraft, onComplete } = await mount({ contract: numeric, progress: progress({ result: { amount: 0 } }), waitForYou: true });
        await changeText(screen, 'review-field-amount', '1');
        await changeText(screen, 'review-field-amount', '1.');
        expect(screen.findByTestId('review-field-amount')?.props.value).toBe('1.');
        const draft = readDraft();
        const remounted = await mount({ contract: numeric, draft, progress: progress({ result: { amount: 0 } }), waitForYou: true });
        expect(remounted.screen.findByTestId('review-field-amount')?.props.value).toBe('1.');
        await changeText(screen, 'review-field-amount', '1.5');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: { amount: 1.5 } });
    });
    it('answers an authored List and boolean through labelled fields while retaining exact array values', async () => {
        const { screen, onComplete } = await mount({ waitForYou: true, progress: progress({ result: { names: [], approved: false } }),
            contract: { kind: 'json', schema: { type: 'object', properties: { names: { type: 'array', items: { type: 'string' }, title: 'Names' }, approved: { type: 'boolean' } }, required: ['names', 'approved'] } } });
        expect(screen.findByTestId('review-editor')).toBeNull();
        expect(screen.findByTestId('review-field-names.add')).not.toBeNull();
        await screen.pressByTestIdAsync('review-field-names.add');
        await changeText(screen, 'review-field-names.item.0', 'Cedar');
        await screen.pressByTestIdAsync('review-field-names.add');
        await changeText(screen, 'review-field-names.item.1', 'Maple');
        expect(screen.findByTestId('review-field-names.up.0')?.props.disabled).toBe(true);
        expect(screen.findByTestId('review-field-names.down.1')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('review-field-names.up.1');
        await screen.pressByTestIdAsync('review-field-approved:true');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: { names: ['Maple', 'Cedar'], approved: true } });
    });
    it('reads a for-each result as one row per item, never as raw JSON with internal keys', async () => {
        const value = [
            { index: 0, status: 'completed', results: { answer: 'Cedar is ready' } },
            { index: 1, status: 'completed', results: { answer: 'Maple is ready' } },
        ];
        const { screen } = await mount({ progress: progress({ blockKind: 'loop', result: value }), contract: undefined, readOnly: true });
        const read = screen.getTextContent();
        expect(read.includes('Cedar is ready')).toBe(true);
        expect(read.includes('Maple is ready')).toBe(true);
        for (const internal of ['"index"', 'status', 'results', '{', '[']) expect(read.includes(internal)).toBe(false);
        expect(screen.findHostByTestId('review-value-0')).toBeTruthy();
        expect(screen.findHostByTestId('review-value-1')).toBeTruthy();
    });
    it('reads object fields by their human names and nested values as words', async () => {
        const screen = await renderScreen(<WorkflowReviewValue value={{ releaseTitle: 'Happier 0.3', counts: { fixed: 491, reopened: 9 } }}
            contract={undefined} testIDPrefix="result" />);
        const read = screen.getTextContent();
        expect(read.includes('releaseTitle')).toBe(false);
        expect(read.includes('Release')).toBe(true);
        expect(read.includes('Fixed: 491')).toBe(true);
        expect(read.includes('{')).toBe(false);
    });
    it('reads an empty list as None, bare or paged, never as its serialization or its cursor', async () => {
        for (const value of [[], { items: [], cursor: null }]) {
            const screen = await renderScreen(<WorkflowReviewValue value={value} contract={undefined}
                testIDPrefix="result" />);
            const read = screen.getTextContent();
            expect(read).toContain(t('workflows.page.inspector.none'));
            expect(read.includes('[]')).toBe(false);
            expect(read.toLowerCase().includes('cursor')).toBe(false);
        }
    });
    describe('an input that was handed to its Agent', () => {
        // What the coordinator seals on the progress record: role, words, values with their references, result contract.
        const chip = (index: number, label: string) => {
            const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, String(index));
            return { kind: MENTION_KIND_V1.workflowInput, ref, label, token: formatInlineReferenceTokenV1({ ref, label }) };
        };
        const given = (blockId: string, value: JsonValue, token?: string): DiscussionPromptContextEntryV1[] => [
            { kind: 'host_reference_metadata', text: JSON.stringify({ reference: { kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] },
                ...(token ? { token } : {}), source: { runId: 'run-hidden' } }) },
            { author: { kind: 'agent_session', displayName: `Workflow result: ${blockId}` }, text: typeof value === 'string' ? value : JSON.stringify(value) },
        ];
        const received = (text: string, references: readonly ReturnType<typeof chip>[], entries: DiscussionPromptContextEntryV1[], input: JsonValue[]) => ({
            document: { text, references: [...references], attachments: [] }, input,
            renderedText: `ROLE RULES\n\n${text}\n\n${renderDiscussionContextBlockV1(entries)}\n\nRESULT CONTRACT`,
        });
        const read = async (value: JsonValue) => (await renderScreen(<WorkflowReviewValue value={value} contract={undefined} testIDPrefix="input"
            definition={{ blocks: [{ kind: 'step', id: 'notes', name: 'Collect notes', document: { text: 'x', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] }} />)).getTextContent();

        it('reads a short value where its chip stood', async () => {
            const check = chip(0, 'Check');
            const visible = await read(received(`Report on ${check.token} today`, [check], given('check', 'All 12 passed', check.token), ['All 12 passed']));
            expect(visible).toContain('Report on All 12 passed today');
        });
        it('reads the whole of a longer text under its name, without the rules and metadata sent around it', async () => {
            const check = chip(0, 'Check');
            const long = `QA-OK <b> & "quoted"\n${'line of the check\n'.repeat(400)}LAST LINE`;
            const visible = await read(received(`Report on ${check.token} today`, [check], given('check', long, check.token), [long]));
            expect(visible.replace(/\s+/g, ' ')).toMatch(/Report on .*Check.* today/);
            expect(visible.match(/line of the check/g)).toHaveLength(400);
            expect(visible).toContain('LAST LINE');
            for (const hidden of ['ROLE RULES', 'RESULT CONTRACT', 'run-hidden', 'Workflow result', 'happier_discussion_context', 'happier-ref'])
                expect(visible).not.toContain(hidden);
        });
        it('draws the table a step wrote as a table, apart from the sentence', async () => {
            const check = chip(0, 'Check');
            const note = '**Ready** for [review](https://example.com/list)\n\n- Invoices load\n\n| Check | Owner |\n| --- | --- |\n| Refunds | Jonas |';
            const visible = await read(received(`Report on ${check.token} today`, [check], given('check', note, check.token), [note]));
            for (const shown of ['Ready', 'review', 'Invoices load', 'Refunds', 'Jonas']) expect(visible).toContain(shown);
            expect(visible).not.toContain('| ---');
        });
        it('says that the value a chip stands for was empty', async () => {
            const check = chip(0, 'Check');
            const visible = await read(received(`Report on ${check.token} today`, [check], given('check', '', check.token), ['']));
            expect(visible).toContain('workflows.page.inspector.none');
        });
        it('keeps the chip of a value that was left out and never shows another value in its place', async () => {
            const skipped = chip(0, 'Optional');
            const check = chip(1, 'Check');
            const visible = await read(received(`${skipped.token} then ${check.token}`, [skipped, check], given('check', 'QA-OK', check.token), ['QA-OK']));
            expect(visible.replace(/\s+/g, ' ')).toMatch(/Optional.* then QA-OK/);
        });
        describe('a Session it was told about', () => {
            const told = (context: JsonValue, token?: string): DiscussionPromptContextEntryV1[] => [
                { kind: 'host_reference_metadata', text: JSON.stringify({ reference: { kind: 'session_context', recentTurns: 1 }, ...(token ? { token } : {}) }) },
                { author: { kind: 'agent_session', displayName: 'Session' }, text: typeof context === 'string' ? context : JSON.stringify(context) },
            ];
            const nothing = { usage: { kind: 'unavailable' }, turns: [], truncated: false };
            const label = 'workflows.input.sessionContext';
            it('shows nothing at all, not even its name, while nothing is known', async () => {
                const visible = await read(received('Check the goal', [], told(nothing), [nothing]));
                expect(visible).toContain('Check the goal');
                expect(visible).not.toMatch(/sessionContext|Usage|Kind|Truncated|Turns|none/);
                expect(await read(received('Check the goal', [], told({ ...nothing, turns: [{ initiator: 'user', text: ' ' }] }), []))).not.toContain(label);
            });
            it('shows the goal, what was said and how much was used, and says only then that a part is missing', async () => {
                const known = { ...nothing, usage: { kind: 'accounted', tokensUsed: 1234 }, turns: [{ initiator: 'user', text: 'Fix the **prices**' }, { initiator: 'host', text: 'Done' }],
                    goal: { id: 'goal-hidden', kind: 'goal', origin: 'happier', status: 'active', title: 'Keep the prices right', updatedAt: 1 } };
                const whole = await read(received('Check the goal', [], told(known), [known]));
                for (const shown of [label, 'Keep the prices right', 'prices', 'Done', 'workflows.input.tokensUsed', '1,234']) expect(whole).toContain(shown);
                expect(whole).not.toMatch(/goal-hidden|accounted|Truncated|sessionContextCut/);
                const cut = { ...known, truncated: true };
                expect(await read(received('Check the goal', [], told(cut), [cut]))).toContain('workflows.input.sessionContextCut');
            });
            it('says only that it was cut off when its record no longer fitted into the prompt', async () => {
                const [metadata, entry] = told('wn","text":"Done"}],"truncated":false}');
                const incomplete = { ...metadata!, text: JSON.stringify({ ...JSON.parse(metadata!.text), incomplete: true }) };
                const visible = await read(received('Check the goal', [], [incomplete, entry!], []));
                expect(visible).toContain('workflows.input.sessionContextCut');
                expect(visible).not.toContain('truncated');
            });
        });
        it('reads a record by its field names under its chip, and a value the words never mention under its step', async () => {
            const check = chip(0, 'Check');
            const visible = await read(received(`Report on ${check.token}`, [check],
                [...given('check', { exitCode: 0, summary: 'All passed' }, check.token), ...given('notes', 'Remember the changelog')],
                [{ exitCode: 0, summary: 'All passed' }, 'Remember the changelog']));
            for (const shown of ['Exit Code', 'All passed', 'Remember the changelog']) expect(visible).toContain(shown);
            expect(visible).not.toContain('{"exitCode"');
        });
    });
    it('reads an authored input as one document with its references as inline chips, not separate rows', async () => {
        const authored = { document: { text: 'Compare with @source before answering', references: [
            { kind: 'external.reference', ref: 'external:identity-only', token: '@source', label: 'Source reference' }], attachments: [] },
            input: [] };
        const screen = await renderScreen(<WorkflowReviewValue value={authored} contract={undefined} testIDPrefix="input" />);
        const document = screen.findHostByTestId('agent-input-document-preview-text');
        expect(document).toBeTruthy();
        const read = screen.getTextContent();
        // One document: the chip label replaces its token inside the sentence.
        expect(read.indexOf('Compare with')).toBeLessThan(read.indexOf('Source reference'));
        expect(read.indexOf('Source reference')).toBeLessThan(read.indexOf('before answering'));
        expect(read.includes('@source')).toBe(false);
        expect(screen.findHostByTestId('input-value-input-0')).toBeFalsy();
    });
    it('says under the accepted input which choices could not be read and what it used', async () => {
        const authored = { document: { text: 'Build the shop', references: [], attachments: [] }, input: [], workStartPreferencesV1: { v: 1, notices: [
            { id: 'coordinationBigWork', status: 'repair_required', source: 'project' }, { id: 'coordinationSaveAsTasks', status: 'unavailable', source: 'team' }] } };
        const screen = await renderScreen(<WorkflowReviewValue value={authored} contract={undefined} testIDPrefix="input" />);
        expect(screen.findAllByTestId('input-work-start').length).toBeGreaterThan(0);
        expect(screen.getTextContent().split('leveledSettings.unread.usedInstead')).toHaveLength(3);
    });
    it('leads with the result and one decision; Edit and Discuss are quiet words, Generate states its consequence (07 §Hold card, audit F9)', async () => {
        const { screen } = await mount({ onDiscuss: () => {} });
        const text = screen.getTextContent();
        expect(text).toContain('workflows.review.generateBody');
        expect(text).not.toContain('workflows.review.discussBody');
        expect(text).toContain('workflows.review.generate');
        expect(screen.findByTestId('review-state')).toBeTruthy();
        expect(screen.findByTestId('review-copy')).toBeTruthy();
        expect(screen.findByTestId('review-show-full')).toBeTruthy();
        const quiet = screen.findByTestId('review-quiet-actions')!;
        for (const testID of ['review-edit', 'review-discuss']) {
            expect(quiet.findAll((node) => node.props.testID === testID).length).toBeGreaterThan(0);
        }
        expect(quiet.findAll((node) => node.props.testID === 'review-generate')).toHaveLength(0);
        expect(screen.findByTestId('review-generate')).not.toBeNull();
        const order = screen.getTextContent();
        expect(order.indexOf('Published')).toBeLessThan(order.indexOf('workflows.review.useResult'));
        expect(order.indexOf('workflows.review.useResult')).toBeLessThan(order.indexOf('workflows.review.generate'));
    });
    it('heads a held value with its source and Copy, or, with no source, with the Result header as a settled one (FIN-DESIGN-ACCEPT-4 B)', async () => {
        const sourceless = await mount();
        // No empty band over the value: Copy and Expand join the Result header, one result anatomy.
        expect(sourceless.screen.findByTestId('review-value-head')).toBeFalsy();
        expect(sourceless.screen.getTextContent()).toContain('workflows.review.title');
        expect(sourceless.screen.findByTestId('review-copy')).toBeTruthy();
        await sourceless.screen.update(<></>);
        const sourced = await mount({ resultSourceLabel: 'Answered by Ana' });
        expect(sourced.screen.findByTestId('review-value-head')).toBeTruthy();
        expect(sourced.screen.getTextContent()).toContain('Answered by Ana');
        expect(sourced.screen.getTextContent()).not.toContain('workflows.review.title');
    });
    it('reads declared result fields in schema order while keeping undeclared output values', async () => {
        const { screen } = await mount({ contract: { kind: 'json', schema: { type: 'object', properties: {
            version: { type: 'string', title: 'Version' }, summary: { type: 'string', title: 'Summary' },
        } } }, progress: progress({ result: { extra: 'Retained', summary: 'Ready to ship', version: '0.3.0' } }) });
        const text = screen.getTextContent();
        expect(text).toContain('Version');
        expect(text).toContain('Summary');
        // An undeclared value keeps its row under its human name (FIN-DESIGN-REVIEW H2: no raw keys).
        expect(text).toContain('Extra');
        expect(text.indexOf('Version')).toBeLessThan(text.indexOf('Summary'));
        expect(text.indexOf('Summary')).toBeLessThan(text.indexOf('Extra'));
        expect(text).toContain('Retained');
    });
    it('retains fieldless Wait Continue while exact evidence is unconfirmed without treating edit access as revoked', async () => {
        const { screen, onComplete } = await mount({ waitForYou: true, contract: undefined,
            progress: progress({ blockKind: 'wait', result: undefined }), disabled: true });
        expect(screen.findHostByTestId('review-use')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).not.toHaveBeenCalled();
        expect(screen.findAllHostsByTestId('review-editor')).toHaveLength(0);
    });
    it('keeps the revision 8 draft against publication 9 after Keep, then warns for revision 10', async () => {
        const { screen, onComplete, publish } = await mount({ contentRevision: '8' });
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', 'My edits');
        const editor = screen.findByTestId('review-field-summary');
        await publish(progress({ result: { summary: 'Newer', approved: true } }), '9');
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('My edits');
        expect(screen.findByTestId('review-field-summary')).toBe(editor);
        await screen.pressByTestIdAsync('review-keep-edits');
        expect(screen.findByTestId('review-newer')).toBeNull();
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenLastCalledWith({ mode: 'use_result', expectedContentRevision: '9',
            value: { summary: 'My edits', approved: false, retained: { exact: [1, 2] } } });
        await publish(progress({ result: { summary: 'Latest', approved: true } }), '10');
        expect(screen.findByTestId('review-newer')).not.toBeNull();
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenLastCalledWith({ mode: 'use_result', expectedContentRevision: '9',
            value: { summary: 'My edits', approved: false, retained: { exact: [1, 2] } } });
        await screen.pressByTestIdAsync('review-use-newer');
        expect(screen.findByTestId('review-field-summary')).toBeNull();
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenLastCalledWith({ mode: 'use_result', expectedContentRevision: '10' });
        expect(screen.getTextContent()).toContain('Latest');
    });
    it('preserves an invalid raw buffer when inspecting and keeping a newer result', async () => {
        const { screen, publish } = await mount({ contract: { kind: 'json', schema: { type: 'object', allOf: [{ required: ['nested'] }] } } });
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-editor', '{ unfinished');
        await publish(progress({ result: { nested: 'new' } }), '8');
        expect(screen.findByTestId('review-editor')?.props.value).toBe('{ unfinished');
        await screen.pressByTestIdAsync('review-keep-edits');
        expect(screen.findByTestId('review-editor')?.props.value).toBe('{ unfinished');
        expect(screen.findByTestId('review-use')?.props.disabled).toBe(true);
    });
    it.each(['text', 'object', 'plan'] as const)('bounds a long %s preview and opens the exact full reading without adopting new bytes', async (kind) => {
        const long = Array.from({ length: 200 }, (_, i) => `Line ${i}`).join('\n');
        const value: JsonValue = kind === 'text' ? long : kind === 'plan' ? { document: long, proposal: { name: 'Keep me' } } : { summary: long, approved: false };
        const { screen, publish, onComplete } = await mount({ progress: progress({ result: value }),
            contract: kind === 'text' ? { kind: 'text' } : { kind: 'json', schema: { type: 'object' } } });
        // The canonical web list adapts content size from recycler state; exercise the
        // neutral viewport contract here, whose backend event adaptation has its own tests.
        const preview = kind === 'object' ? screen.findByType(VirtualizedList as never) : screen.findByTestId('review-preview-scroll');
        expect(preview).not.toBeNull();
        const maxHeight = preview?.props.style.maxHeight;
        expect(maxHeight).toBeGreaterThan(0);
        expect(maxHeight).toBeLessThan(200 * 20);
        const fades = () => screen.findByTestId('review-preview')?.findAll((node) => String(node.type) === 'LinearGradient');
        expect(fades()).toHaveLength(0);
        await act(async () => {
            preview?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: maxHeight } } });
            preview?.props.onContentSizeChange(390, 4000);
        });
        expect(fades()).toHaveLength(1);
        await act(async () => preview?.props.onContentSizeChange(390, 120));
        expect(fades()).toHaveLength(0);
        await screen.pressByTestIdAsync('review-show-full');
        const full = screen.findByTestId('review-full-value');
        expect(full).not.toBeNull();
        expect(full?.findAll((node) => node.props.markdown === long || node.props.children === long).length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('review-full-copy');
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
        await publish(progress({ result: kind === 'text' ? 'Newer' : { document: 'Newer' } }), '8');
        expect(screen.findByTestId('review-full-value')).toBe(full);
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7' });
    });
    it('lets a read-only reviewer explicitly inspect newer publications without enabling decisions', async () => {
        const onDiscuss = vi.fn();
        const onEditPlan = vi.fn(async () => {});
        const onRunPlan = vi.fn(async () => {});
        const { screen, onComplete, publish } = await mount({ readOnly: true, onDiscuss, onEditPlan, onRunPlan });
        await screen.pressByTestIdAsync('review-show-full');
        const full = screen.findByTestId('review-full-value');
        const newer = { summary: 'Updated publication', approved: true, retained: { exact: [3, 4] } };
        await publish(progress({ result: newer }), '8');
        expect(screen.getTextContent()).toContain('Published');
        expect(screen.getTextContent()).not.toContain(newer.summary);
        await screen.pressByTestIdAsync('review-full-copy');
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(JSON.stringify(progress().result, null, 2));
        expect(screen.findByTestId('review-show-newer')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('review-show-newer');
        expect(screen.getTextContent()).toContain(newer.summary);
        expect(screen.findByTestId('review-newer')).toBeNull();
        // An already-open inspection stays on its selected bytes until opened again.
        expect(screen.findByTestId('review-full-value')).toBe(full);
        await screen.pressByTestIdAsync('review-full-copy');
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(JSON.stringify(progress().result, null, 2));
        await screen.pressByTestIdAsync('review-copy');
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(JSON.stringify(newer, null, 2));
        await screen.pressByTestIdAsync('review-show-full');
        await screen.pressByTestIdAsync('review-full-copy');
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(JSON.stringify(newer, null, 2));
        for (const action of ['use', 'edit', 'generate', 'discuss', 'plan-run', 'plan-edit']) {
            expect(screen.findByTestId(`review-${action}`)).toBeNull();
        }
        expect(onComplete).not.toHaveBeenCalled();
        expect(onDiscuss).not.toHaveBeenCalled();
        expect(onEditPlan).not.toHaveBeenCalled();
        expect(onRunPlan).not.toHaveBeenCalled();
    });
    it('uses the exact shown edited value while preserving fields outside the simple form', async () => {
        const { screen, onComplete } = await mount();
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', 'Human edit');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: {
            summary: 'Human edit', approved: false, retained: { exact: [1, 2] },
        } });
    });
    it('keeps local newer-publication choices usable after losing edit authority with a retained draft', async () => {
        const access = { readOnly: false, pending: false };
        const { screen, publish, onComplete } = await mount(access);
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', 'Retained local edits');
        access.readOnly = true;
        await publish(progress({ result: { summary: 'New readable publication', approved: true } }), '8');
        expect(screen.findByTestId('review-use')).toBeNull();
        expect(screen.findByTestId('review-field-summary')?.props.editable).toBe(false);
        expect(screen.findByTestId('review-keep-edits')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('review-keep-edits');
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('Retained local edits');
        expect(screen.findByTestId('review-newer')).toBeNull();
        access.pending = true;
        await publish(progress({ result: { summary: 'Latest readable publication', approved: true } }), '9');
        expect(screen.findByTestId('review-use-newer')?.props.disabled).toBe(true);
        expect(screen.findByTestId('review-keep-edits')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('review-use-newer');
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('Retained local edits');
        access.pending = false;
        await publish(progress({ result: { summary: 'Latest readable publication', approved: true } }), '9');
        expect(screen.findByTestId('review-use-newer')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('review-use-newer');
        expect(screen.findByTestId('review-field-summary')).toBeNull();
        expect(screen.getTextContent()).toContain('Latest readable publication');
        await screen.pressByTestIdAsync('review-show-full');
        expect(screen.findByTestId('review-full-value')).not.toBeNull();
        expect(screen.findByTestId('review-use')).toBeNull();
        expect(onComplete).not.toHaveBeenCalled();
    });
    it('edits an empty held result and accepts only a valid replacement', async () => {
        const { screen, onComplete } = await mount({ progress: progress({ result: undefined }), canGenerate: false });
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', 'Typed replacement');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('review-field-approved:true');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7',
            value: { summary: 'Typed replacement', approved: true } });
    });
    it('keeps invalid edits visible and cannot use a value rejected by the canonical schema', async () => {
        const { screen, onComplete } = await mount();
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', '');
        expect(screen.findByTestId('review-use')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).not.toHaveBeenCalled();
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('');
    });
    it('pins the displayed draft revision and preserves it when a newer publication arrives', async () => {
        const onComplete = vi.fn(async () => {});
        const onChangeDraft = vi.fn();
        const draft = { text: JSON.stringify({ summary: 'Local edit', approved: true }), contentRevision: '7' };
        const screen = await renderScreen(<WorkflowReviewCard progress={progress({ result: { summary: 'Newer', approved: false } })}
            contract={contract} waitForYou={false} contentRevision="8" draft={draft}
            onChangeDraft={onChangeDraft} onComplete={onComplete} testIDPrefix="review" />, { wrapper: ReviewCardProvider });
        expect(screen.findByTestId('review-newer')).not.toBeNull();
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('Local edit');
        await changeText(screen, 'review-field-summary', 'Still local');
        expect(onChangeDraft).toHaveBeenLastCalledWith({ text: JSON.stringify({ summary: 'Still local', approved: true }, null, 2), contentRevision: '7',
            editedAt: expect.any(Number), rawTextValues: { summary: 'Still local' } });
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: { summary: 'Local edit', approved: true } });
    });
    it('does not call an unchanged publication a newer result or submit a stale read token', async () => {
        const onComplete = vi.fn(async () => {});
        const value = { summary: 'Published', approved: false };
        const screen = await renderScreen(<WorkflowReviewCard progress={progress({ result: { approved: false, summary: 'Published' } })}
            contract={contract} waitForYou={false} contentRevision="8" draft={undefined}
            reading={{ value, revision: '7' }} onChangeDraft={() => {}} onComplete={onComplete} testIDPrefix="review" />, { wrapper: ReviewCardProvider });
        expect(screen.findAllHostsByTestId('review-newer')).toHaveLength(0);
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '8' });
    });
    it('cancels edits back to stored bytes and uses the stored result without rewriting it', async () => {
        const { screen, onComplete } = await mount();
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', 'Discard this edit');
        await screen.pressByTestIdAsync('review-cancel');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7' });
    });
    it('offers typed Wait values without Generate or Discuss, and fieldless Continue', async () => {
        const { screen, onComplete } = await mount({ waitForYou: true, progress: progress({ blockKind: 'wait', result: undefined }), onDiscuss: vi.fn() });
        expect(screen.findByTestId('review-generate')).toBeNull();
        expect(screen.findByTestId('review-discuss')).toBeNull();
        await changeText(screen, 'review-field-summary', 'Human value');
        await screen.pressByTestIdAsync('review-field-approved:true');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: { summary: 'Human value', approved: true } });
        const empty = await mount({ waitForYou: true, contract: undefined, progress: progress({ blockKind: 'wait', result: undefined }) });
        await empty.screen.pressByTestIdAsync('review-use');
        expect(empty.onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7' });
    });
    it('answers a closed empty Wait with an empty object and lets an open Wait accept JSON', async () => {
        const wait = progress({ blockKind: 'wait', result: undefined });
        const closed = await mount({
            waitForYou: true, progress: wait,
            contract: { kind: 'json', schema: { type: 'object', properties: {}, additionalProperties: false } },
        });
        expect(closed.screen.findByTestId('review-editor')).toBeNull();
        await closed.screen.pressByTestIdAsync('review-use');
        expect(closed.onComplete).toHaveBeenCalledExactlyOnceWith({
            mode: 'use_result', expectedContentRevision: '7', value: {},
        });

        const open = await mount({
            waitForYou: true, progress: wait,
            contract: { kind: 'json', schema: { type: 'object', properties: {} } },
        });
        expect(open.screen.findByTestId('review-editor')).not.toBeNull();
        await changeText(open.screen, 'review-editor', '{"answer":true}');
        await open.screen.pressByTestIdAsync('review-use');
        expect(open.onComplete).toHaveBeenCalledExactlyOnceWith({
            mode: 'use_result', expectedContentRevision: '7', value: { answer: true },
        });
    });

    it('guides an untouched Wait without an error alert, then states a touched field problem once', async () => {
        const { screen } = await mount({ waitForYou: true, progress: progress({ blockKind: 'wait', result: undefined }) });
        expect(screen.findByTestId('review-use')?.props.disabled).toBe(true);
        expect(screen.findByTestId('review-validation')).not.toBeNull();
        expect(screen.findByTestId('review-validation')?.props.accessibilityRole).not.toBe('alert');
        expect(screen.getTextContent()).toContain('workflows.review.enterValues');
        expect(screen.getTextContent()).not.toContain('workflows.review.noValue');
        expect(screen.getTextContent()).not.toContain('workflows.review.invalid');
        expect(screen.getTextContent()).not.toContain('workflows.issue.');
        await changeText(screen, 'review-field-summary', 'x');
        await changeText(screen, 'review-field-summary', '');
        const text = screen.getTextContent();
        expect(screen.findByTestId('review-validation')?.props.accessibilityRole).toBe('alert');
        expect(text.split('workflows.review.invalid').length - 1).toBe(1);
        // Only the touched field speaks; the untouched required boolean stays quiet.
        expect(text.split('workflows.issue.').length - 1).toBe(1);
    });
    it.each([false, true])('shows the authored Wait question while respecting hosted identity ownership (%s)', async (hosted) => {
        const { screen } = await mount({ waitForYou: true, progress: progress({ blockKind: 'wait', result: undefined }),
            waitIdentity: { ...(hosted ? {} : { title: 'Check the release', subtitle: 'Reviewer lane · Attempt 2' }),
                prompt: 'Check **the release notes** before continuing.' } });
        if (hosted) {
            expect(screen.getTextContent()).not.toContain('Check the release');
            expect(screen.getTextContent()).not.toContain('workflows.review.waitTitle');
        } else {
            expect(screen.getTextContent()).toContain('Check the release');
            expect(screen.getTextContent()).toContain('Reviewer lane · Attempt 2');
            expect(screen.getTextContent()).toContain('workflows.review.waitTitle');
        }
        expect(screen.getTextContent()).toContain('workflows.review.waitBody');
        expect(screen.findHostByTestId('review-wait-prompt')).not.toBeNull();
        expect(screen.getTextContent()).toContain('the release notes');
        expect(screen.findAllHostsByTestId('review-use')).toHaveLength(1);
    });
    it('offers permitted decision values without asking a person to author JSON', async () => {
        const { screen, onComplete } = await mount({ waitForYou: true,
            contract: { kind: 'decision', decisions: ['continue', 'stop'] },
            progress: progress({ blockKind: 'wait', result: undefined }) });
        await screen.pressByTestIdAsync('review-decision:continue');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value: 'continue' });
        expect(screen.findAllHostsByTestId('review-editor')).toHaveLength(0);
    });
    it('does not describe a required boolean value as optional', async () => {
        const { screen } = await mount({ waitForYou: true,
            progress: progress({ blockKind: 'wait', result: undefined }) });
        expect(screen.findAllHostsByTestId('review-field-approved:unset')).toHaveLength(0);
    });
    it('records offline Generate intent and describes the canonical pending request while keeping Use available', async () => {
        const { screen, onComplete } = await mount({ machineReachable: false, machineName: 'Devbox',
            progress: progress({ review: { decision: { kind: 'generate', requestedFromContentRevision: '6' } } }) });
        expect(screen.findByTestId('review-generation-requested')).not.toBeNull();
        expect(screen.findByTestId('review-use')?.props.disabled).toBe(false);
        await screen.pressByTestIdAsync('review-generate');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'generate', expectedContentRevision: '7' });
    });
    it('offers Stop for an in-flight generation through its owning session interrupt', async () => {
        const onStopGeneration = vi.fn(async () => {});
        const { screen } = await mount({ lifecycle: 'running', generation: { attempt: '1', onStop: onStopGeneration },
            progress: progress() });
        await screen.pressByTestIdAsync('review-stop-generation');
        expect(onStopGeneration).toHaveBeenCalledOnce();
        expect(screen.findByTestId('review-use')).toBeNull();
    });
    it('keeps the Open PR disagreement on the existing Wait decision and Stop paths', async () => {
        const stop = vi.fn();
        const { screen, onComplete } = await mount({ waitForYou: true, contract: undefined,
            waitIdentity: { title: 'Second opinion disagreed', prompt: 'Review these risks',
                primaryLabel: 'Open the pull request anyway', consequence: 'Open pull request runs next.',
                previousResult: { value: { risks: 'Missing rollback evidence' }, contract: undefined },
                onStop: stop, stopConsequence: 'No pull request is opened.' },
            progress: progress({ blockKind: 'wait', result: undefined }) });
        expect(screen.getTextContent()).toContain('Missing rollback evidence');
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7' });
        await screen.pressByTestIdAsync('review-stop-wait');
        expect(stop).toHaveBeenCalledOnce();
    });
    it('claims nothing was edited when Edit opens the field and the value is unchanged (§2.3 item 8)', async () => {
        const { screen } = await mount();
        await screen.pressByTestIdAsync('review-edit');
        expect(screen.findByTestId('review-field-summary')).not.toBeNull();
        expect(screen.findByTestId('review-draft-provenance')).toBeNull();
        await changeText(screen, 'review-field-summary', 'A real change');
        expect(screen.findByTestId('review-draft-provenance')).not.toBeNull();
    });
    it('renders a text answer through the Markdown owner, never as raw pipes', async () => {
        const screen = await renderScreen(<WorkflowReviewValue value={'| File | Size |\n| --- | --- |\n| a | 1 |'} contract={undefined} testIDPrefix="answer" />);
        const text = screen.getTextContent();
        expect(text).toContain('File');
        expect(text).not.toContain('---');
    });
    it('lets a person read the agent version without replacing their unpublished edits', async () => {
        const { screen, readDraft } = await mount();
        await screen.pressByTestIdAsync('review-edit');
        await changeText(screen, 'review-field-summary', 'My unpublished answer');
        expect(readDraft()?.editedAt).toEqual(expect.any(Number));
        expect(screen.findByTestId('review-draft-provenance')).not.toBeNull();
        const editedAt = readDraft()?.editedAt;
        await screen.pressByTestIdAsync('review-show-agent-version');
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('My unpublished answer');
        expect(readDraft()?.editedAt).toBe(editedAt);
        expect(screen.findByTestId('review-full-value')).not.toBeNull();
    });
    it('reads an agent publication after keeping edits to an initially empty human Wait', async () => {
        const { screen, readDraft, publish } = await mount({ waitForYou: true,
            progress: progress({ blockKind: 'wait', result: undefined }) });
        await changeText(screen, 'review-field-summary', 'My unpublished answer');
        const editedAt = readDraft()?.editedAt;
        await publish(progress({ blockKind: 'wait', result: { summary: 'Agent publication', approved: true } }), '8');
        await screen.pressByTestIdAsync('review-keep-edits');
        await screen.pressByTestIdAsync('review-show-agent-version');
        expect(screen.getTextContent()).toContain('Agent publication');
        expect(screen.findByTestId('review-field-summary')?.props.value).toBe('My unpublished answer');
        expect(readDraft()?.editedAt).toBe(editedAt);
        expect(screen.findByTestId('review-full-value')).not.toBeNull();
    });
    it('uses raw JSON for advanced schemas without dropping undeclared fields', async () => {
        const { screen, onComplete } = await mount({ contract: { kind: 'json', schema: {
            type: 'object', allOf: [{ required: ['nested'] }], properties: { nested: { type: 'object' } },
        } }, progress: progress({ result: { nested: { values: [1, 2] }, preserved: 'yes' } }) });
        await screen.pressByTestIdAsync('review-edit');
        const value = { nested: { values: [1, 2, 3] }, preserved: 'yes' };
        await changeText(screen, 'review-editor', JSON.stringify(value));
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7', value });
    });
    it('shows every structured result field before approving a result with a document', async () => {
        const value = { document: 'Release notes', status: 'Verified on staging' };
        const { screen, onComplete } = await mount({
            lifecycle: 'waiting_for_review',
            contract: { kind: 'json', schema: { type: 'object', properties: {
                document: { type: 'string' }, status: { type: 'string' },
            }, required: ['document', 'status'] } },
            progress: progress({ result: value }),
            onEditPlan: vi.fn(async () => {}),
        });
        expect(screen.getTextContent()).toContain(value.document);
        expect(screen.getTextContent()).toContain(value.status);
        expect(screen.findHostByTestId('review-plan-edit')).toBeNull();
        await screen.pressByTestIdAsync('review-show-full');
        const full = screen.findByTestId('review-full-value');
        expect(full?.findAll((node) => node.props.children === value.document).length).toBeGreaterThan(0);
        expect(full?.findAll((node) => node.props.children === value.status).length).toBeGreaterThan(0);
        await screen.pressByTestIdAsync('review-use');
        expect(onComplete).toHaveBeenCalledWith({ mode: 'use_result', expectedContentRevision: '7' });
    });
    it('detects Plan from shown JSON, gates Run on proposal validity, and retains completed Plan actions', async () => {
        const onEditPlan = vi.fn(async () => {});
        const onRunPlan = vi.fn(async () => {});
        const value = { document: '# Plan\nDo the work.', proposal: { name: 'Proposed' } };
        const options = { contract: { kind: 'json', schema: { type: 'object' } }, progress: progress({ result: value }),
            planProposalValid: true, onEditPlan, onRunPlan, lifecycle: 'completed' } satisfies Partial<WorkflowReviewCardProps>;
        const { screen, onComplete } = await mount(options);
        expect(screen.findByTestId('review-plan-document')).not.toBeNull();
        expect(screen.findByTestId('review-use')).toBeNull();
        await screen.pressByTestIdAsync('review-plan-run');
        await screen.pressByTestIdAsync('review-plan-edit');
        expect(onRunPlan).toHaveBeenCalledWith(value, '7');
        expect(onEditPlan).toHaveBeenCalledWith(value, '7');
        expect(onComplete).not.toHaveBeenCalled();
        const invalid = await mount({ ...options, planProposalValid: false, lifecycle: 'waiting_for_review' });
        expect(invalid.screen.findByTestId('review-plan-run')).toBeNull();
        expect(invalid.screen.findByTestId('review-plan-edit')).not.toBeNull();
    });
    it('keeps one primary action outside the phone value scroller', async () => {
        const { screen } = await mount({ primaryActionPlacement: 'footer' });
        expect(screen.findAllHostsByTestId('review-use')).toHaveLength(1);
        const primary = screen.findByTestId('review-primary');
        const scroll = screen.findByTestId('review-scroll');
        expect(primary).not.toBeNull();
        expect(scroll).not.toBeNull();
        expect(scroll?.findAll((node) => node.props.testID === 'review-primary')).toHaveLength(0);
    });
    it('scrolls one thing in the pane: the value and its facts, while the decision stays reachable (owner 09.16.46)', async () => {
        const { screen } = await mount({ primaryActionPlacement: 'footer', belowResult: <></> });
        expect(screen.findByTestId('review-scroll')).not.toBeNull();
        // A second bounded scroller inside the first would clip the value with nothing to reach it.
        expect(screen.findByTestId('review-preview-scroll')?.props.style).not.toEqual(expect.objectContaining({ maxHeight: expect.any(Number) }));
    });
});
