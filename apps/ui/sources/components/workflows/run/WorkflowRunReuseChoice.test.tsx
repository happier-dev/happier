import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { t } from '@/text';
import type { WorkflowRunRepeatAudience, WorkflowRunReuseReview } from './WorkflowRunComposer';
import { WorkflowRunReuseChoiceView } from './WorkflowRunReuseChoice';

afterEach(standardCleanup);

const leavesOut: WorkflowRunReuseReview['privateStart'] = { kind: 'ready', omittedBlockIds: ['post'], omittedBlocks: [{ blockId: 'post', name: 'Post the report' }] };

const audience = { visibleTeamId: 'team', teamLabel: 'Shop team', discussion: undefined, sessionIds: [] };
const render = (review: Partial<WorkflowRunReuseReview>, reached: WorkflowRunRepeatAudience | null = audience, canChangeInputs = false) => renderScreen(<WorkflowRunReuseChoiceView disabled={false}
    audience={reached} canChangeInputs={canChangeInputs} review={{ choice: 'private', onChangeChoice: () => {}, repeatAvailable: true,
        acceptedInputs: {}, acceptedAudience: audience, changedSessionIds: () => [],
        effects: [{ sourceKey: '$root', blockId: 'post', name: 'Post the report' }], privateStart: leavesOut, ...review }} />);

it('says who an exact repeat goes to and which steps happen a second time', async () => {
    const text = (await render({ choice: 'repeat' })).getTextContent();
    for (const part of ['Shop team', 'Post the report', t('repeatResult.reuse.happensAgain')]) expect(text).toContain(part);
    expect(text).not.toContain(t('repeatResult.reuse.notAgain'));
});

it('offers the same steps with other inputs, and says how to see where that goes before one is changed', async () => {
    const onChangeChoice = vi.fn();
    const offered = await render({ onChangeChoice }, null, true);
    for (const part of [t('repeatResult.reuse.changed'), t('repeatResult.reuse.changedBody')]) expect(offered.getTextContent()).toContain(part);
    await offered.pressByTestIdAsync('workflow-run-reuse-changed');
    expect(onChangeChoice).toHaveBeenCalledWith('changed');
    const unchanged = (await render({ choice: 'changed' }, null, true)).getTextContent();
    for (const part of [t('repeatResult.reuse.changeFirst'), 'Post the report']) expect(unchanged).toContain(part);
    expect(unchanged).not.toContain('Shop team');
    const changed = (await render({ choice: 'changed' }, audience, true)).getTextContent();
    for (const part of [t('repeatResult.reuse.goesTo'), 'Shop team']) expect(changed).toContain(part);
    expect(changed).not.toContain(t('repeatResult.reuse.changeFirst'));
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
    ['file_edition_unavailable', () => t('repeatResult.reuse.fileGone', { name: 'ads-november.csv' }), () => t('repeatResult.reuse.startWithFile')],
    ['unavailable_reference', () => t('repeatResult.reuse.belongsToFirst', { name: 'ads-november.csv' }), () => t('repeatResult.reuse.startItself')],
    ['child_workflow', () => t('repeatResult.reuse.startsAnother', { name: 'ads-november.csv' }), () => t('repeatResult.reuse.startItself')],
    ['invalid_definition', () => t('repeatResult.reuse.cannotStart'), () => t('repeatResult.reuse.startItself')],
] as const)('says why a private start is not possible (%s) and what to do', async (reason, why, next) => {
    const text = (await render({ privateStart: { kind: 'unavailable', reason, name: 'ads-november.csv' } })).getTextContent();
    expect(text).toContain(why());
    expect(text).toContain(next());
});

it('offers no exact repeat where the Run cannot be repeated', async () => {
    const screen = await render({ repeatAvailable: false });
    expect(screen.findByTestId('workflow-run-reuse-repeat')).toBeNull();
    expect(screen.getTextContent()).toContain('Post the report');
});
