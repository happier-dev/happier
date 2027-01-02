import * as React from 'react';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import type { WorkflowRunRepeatAudience, WorkflowRunReuseFile, WorkflowRunReuseReview } from './WorkflowRunComposer';
import { WorkflowRunReuseChoiceView } from './WorkflowRunReuseChoice';

afterEach(standardCleanup);

const leavesOut: WorkflowRunReuseReview['privateStart'] = { kind: 'ready', omittedBlockIds: ['post'], omittedBlocks: [{ blockId: 'post', name: 'Post the report' }], acceptedFileEditions: [], liveFiles: [] };

const audience = { visibleTeamId: 'team', teamLabel: 'Shop team', discussion: undefined, sessionIds: [] };
const render = (review: Partial<WorkflowRunReuseReview>, reached: WorkflowRunRepeatAudience | null = audience, canChangeInputs = false, files: Partial<React.ComponentProps<typeof WorkflowRunReuseChoiceView>> = {}) => renderScreen(<WorkflowRunReuseChoiceView disabled={false} onlyYou={review.choice === undefined || review.choice === 'private'} inputs={[]} files={[]} onFileRead={() => {}} onReplaceFiles={() => {}} onLeave={() => {}} {...files}
    audience={reached} canChangeInputs={canChangeInputs} review={{ choice: 'private', onChangeChoice: () => {}, repeatAvailable: true, changedSteps: null,
        acceptedInputs: {}, acceptedAudience: audience, changedSessionIds: () => [],
        runId: 'run-1', ranAt: Date.UTC(2026, 2, 5), artifactReplacements: {}, onReplaceArtifacts: () => {}, replacementsRefusal: null, omittedBlocks: review.privateStart ? [] : [{ blockId: 'post', name: 'Post the report' }], fileInputNames: () => [],
        effects: [{ sourceKey: '$root', blockId: 'post', name: 'Post the report' }], privateStart: leavesOut, ...review }} />);

it('says who an exact repeat goes to and which steps happen a second time', async () => {
    const text = (await render({ choice: 'repeat' })).getTextContent();
    for (const part of ['Shop team', 'Post the report', t('repeatResult.reuse.happensAgain')]) expect(text).toContain(part);
    expect(text).not.toContain(t('repeatResult.reuse.notAgain'));
});

it('offers the same steps with other inputs, and says how to see where that goes before one is changed', async () => {
    const onChangeChoice = vi.fn();
    const offered = await render({ onChangeChoice }, null, true);
    expect(offered.getTextContent()).toContain(t('repeatResult.reuse.changed'));
    await offered.pressByTestIdAsync('workflow-run-reuse-changed');
    expect(onChangeChoice).toHaveBeenCalledWith('changed');
    const unchanged = (await render({ choice: 'changed' }, null, true)).getTextContent();
    for (const part of [t('repeatResult.reuse.changeFirst'), 'Post the report']) expect(unchanged).toContain(part);
    expect(unchanged).not.toContain('Shop team');
    const changed = (await render({ choice: 'changed' }, audience, true)).getTextContent();
    for (const part of [t('repeatResult.reuse.goesTo'), 'Shop team']) expect(changed).toContain(part);
    expect(changed).not.toContain(t('repeatResult.reuse.changeFirst'));
});

it('offers a Run whose steps changed while it ran with its last and its first steps, in place of the exact repeat', async () => {
    const onChangeChoice = vi.fn();
    const screen = await render({ onChangeChoice, changedSteps: { last: null, first: null } }, null, true);
    for (const gone of ['workflow-run-reuse-repeat', 'workflow-run-reuse-changed']) expect(screen.findByTestId(gone)).toBeNull();
    const text = screen.getTextContent();
    expect(text.indexOf(t('repeatResult.reuse.lastSteps'))).toBeGreaterThan(-1);
    expect(text.indexOf(t('repeatResult.reuse.firstSteps'))).toBeGreaterThan(text.indexOf(t('repeatResult.reuse.lastSteps')));
    await screen.pressByTestIdAsync('workflow-run-reuse-first');
    expect(onChangeChoice).toHaveBeenCalledWith('first');
});

it('tells the last steps from the first ones, each in the order they run, whichever is chosen', async () => {
    // The Run the walk repeated: one step left out, another put in its place.
    const step = (id: string, name: string) => ({ kind: 'step', id, name, document: { text: `${name}.` } });
    const [check, pack, proofread, setOut] = [step('check', 'Check the display card'), step('pack', 'Pack the display card'),
        step('step-1', 'Proofread the display label'), step('set-out', 'Set out the display card')];
    const changedSteps = { first: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [check, pack, setOut] }),
        last: WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [check, proofread, setOut] }) };
    for (const choice of ['private', 'last', 'first'] as const) {
        const screen = await render({ choice, changedSteps });
        expect(screen.getTextContent(screen.findByTestId('workflow-run-reuse-last')!)).toContain('Check the display card → Proofread the display label → Set out the display card');
        expect(screen.getTextContent(screen.findByTestId('workflow-run-reuse-first')!)).toContain('Check the display card → Pack the display card → Set out the display card');
    }
});

it('names what a private start leaves out, with the reason, and offers the exact repeat', async () => {
    const onChangeChoice = vi.fn();
    const screen = await render({ onChangeChoice });
    const text = screen.getTextContent();
    for (const part of ['Post the report', t('repeatResult.reuse.notAgainBody', { count: 1 })]) expect(text).toContain(part);
    expect(text).not.toContain(t('repeatResult.reuse.happensAgain'));
    await screen.pressByTestIdAsync('workflow-run-reuse-repeat');
    expect(onChangeChoice).toHaveBeenCalledWith('repeat');
});

it.each([
    ['file_edition_unavailable', () => t('repeatResult.reuse.fileGone', { name: 'ads-november.csv' })],
    ['unavailable_reference', () => t('repeatResult.reuse.belongsToFirst', { name: 'ads-november.csv' })],
    ['child_workflow', () => t('repeatResult.reuse.startsAnother', { name: 'ads-november.csv' })],
    ['invalid_definition', () => t('repeatResult.reuse.stepNeedsLeftOut', { name: 'ads-november.csv' })],
] as const)('says what a private start is missing (%s)', async (reason, why) => {
    const text = (await render({ privateStart: { kind: 'unavailable', reason, name: 'ads-november.csv' } })).getTextContent();
    expect(text).toContain(why());
    expect(text).toContain(t('repeatResult.reuse.cannotStart'));
});

it('names once a file several steps read again from the chosen folder', async () => {
    const orders = { name: 'orders.csv', path: 'shop/orders.csv' };
    const text = (await render({ privateStart: { ...leavesOut, liveFiles: [{ blockId: 'read', ...orders }, { blockId: 'check', ...orders }] } })).getTextContent();
    expect(text.split(t('repeatResult.reuse.readFromChosen', { path: orders.path }))).toHaveLength(2);
});

it('offers no exact repeat where the Run cannot be repeated', async () => {
    const screen = await render({ repeatAvailable: false });
    expect(screen.findByTestId('workflow-run-reuse-repeat')).toBeNull();
    expect(screen.getTextContent()).toContain('Post the report');
});

it('goes on without a file that is gone, and names the step that still needs it', async () => {
    const onReplaceFiles = vi.fn();
    const file: WorkflowRunReuseFile = { key: 'ads', name: 'ads-november.csv', accepted: { artifactId: 'ads', bodyVersion: 4 }, reads: [{ sourceKey: '$root', blockId: 'read' }],
        read: { state: 'gone', retry: () => {} }, takes: { state: 'gone', retry: () => {} }, replaceable: true, replacement: undefined };
    const screen = await render({}, audience, false, { files: [file], onReplaceFiles });
    await screen.pressByTestIdAsync('workflow-run-reuse-gone:ads:without');
    expect(onReplaceFiles).toHaveBeenCalledWith([{ file, by: 'without' }]);
    const refused = await render({ replacementsRefusal: { kind: 'unavailable', reason: 'invalid_definition', blockId: 'compare', name: 'Compare the costs' } },
        audience, false, { files: [{ ...file, replacement: null }], onReplaceFiles });
    expect(refused.getTextContent()).toContain(t('repeatResult.reuse.stepNeedsFile', { name: 'Compare the costs' }));
    // The choice stays, so another file can still be taken.
    expect(refused.findByTestId('workflow-run-reuse-gone:ads:other')).not.toBeNull();
});

it('counts every file the newest choice takes, also one that did not change since', async () => {
    const saved = [['ads', 'ads-november.csv', 5, Date.UTC(2026, 2, 14)], ['shop', 'shop-november.csv', 4, Date.UTC(2026, 2, 3)]] as const;
    storage.getState().applyArtifacts(saved.map(([id, title, bodyVersion, at]) => ({ id, title, header: { kind: 'table', title }, headerVersion: 1, bodyVersion, seq: 1,
        createdAt: at, updatedAt: at, isDecrypted: true, storageMode: 'plain' })));
    const read = { state: 'ready' as const, savedAt: Date.UTC(2026, 2, 3), retry: () => {} };
    const text = (await render({}, audience, false, { files: saved.map(([artifactId, name]): WorkflowRunReuseFile => ({ key: artifactId, name, accepted: { artifactId, bodyVersion: 4 },
        reads: [{ sourceKey: '$root', blockId: artifactId }], read, takes: read, replaceable: true, replacement: undefined })) })).getTextContent();
    expect(text).toContain(t('repeatResult.reuse.fromThen', { count: 2 }));
    expect(text).toContain(t('repeatResult.reuse.newest', { count: 2 }));
});

it('lets a file that could not be opened be read again', async () => {
    const retry = vi.fn();
    const failed = { state: 'failed' as const, retry };
    const screen = await render({}, audience, false, { files: [{ key: 'ads', name: 'ads-november.csv', accepted: { artifactId: 'ads', bodyVersion: 4 },
        reads: [{ sourceKey: '$root', blockId: 'read' }], read: failed, takes: failed, replaceable: true, replacement: undefined }] });
    expect(screen.findByTestId('workflow-run-reuse-gone')).toBeNull();
    await screen.pressByTestIdAsync('workflow-run-reuse-file-retry');
    expect(retry).toHaveBeenCalledOnce();
});
