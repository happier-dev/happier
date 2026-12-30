import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { t } from '@/text';
import type { WorkflowRunReuseReview } from './WorkflowRunComposer';
import { WorkflowRunReuseChoiceView } from './WorkflowRunReuseChoice';

afterEach(standardCleanup);

const accepted: WorkflowRunReuseReview['audience'] = { kind: 'accepted', visibleTeamId: 'team', teamLabel: 'Shop team', discussion: undefined,
    sessionIds: ['delivery'], sessionLabels: ['Delivery prices'] };
const leavesOut: WorkflowRunReuseReview['privateStart'] = { kind: 'ready', omittedBlockIds: ['post'], omittedBlocks: [{ blockId: 'post', name: 'Post the report' }] };

const render = (review: Partial<WorkflowRunReuseReview>) => renderScreen(<WorkflowRunReuseChoiceView disabled={false}
    review={{ choice: 'private', onChangeChoice: () => {}, repeatAvailable: true, audience: { kind: 'private' }, privateStart: leavesOut, ...review }} />);

it('says who an exact repeat goes to and which steps happen a second time', async () => {
    const text = (await render({ choice: 'repeat', audience: accepted })).getTextContent();
    for (const part of ['Shop team', 'Delivery prices', 'Post the report', t('repeatResult.reuse.happensAgain')]) expect(text).toContain(part);
    expect(text).not.toContain(t('repeatResult.reuse.notAgain'));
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
