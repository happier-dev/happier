import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { PlanCard } from './PlanCard';
import { PlanSavedJobCard } from './PlanSavedJobCard';
import type { PlanCardModel, PlanTrackerCopy } from './planCardModel';

afterEach(standardCleanup);

const mount = (tracker: Partial<PlanTrackerCopy>, saved = true) => {
    const model: PlanCardModel = {
        lead: null, options: [], primary: 'start', state: { kind: 'waiting' }, onStart: () => {}, onSave: saved ? undefined : () => {},
        content: { text: '', steps: [{ id: 'email', title: 'Email' }, { id: 'page', title: 'Page' }], groups: [], watchOut: [], checks: [] },
        tracker: { place: 'Linear', mark: null, job: 'Sale', total: 3, ...tracker },
    };
    return renderScreen(<PlanCard model={model} saved={saved ? { count: 2, open: null } : undefined} />);
};

it('says before the save which issues the tracker gets, and nothing of them as made', async () => {
    const screen = await mount({}, false);
    expect(screen.getTextContent()).toContain(t('session.planOutput.trackerPlanned', { place: 'Linear', job: 'Sale', count: 2 }));
    expect(screen.findByTestId('plan-card-state')).toBeNull();
});

it('asks again only for the refused part', async () => {
    const onSend = vi.fn();
    const screen = await mount({ made: 2, news: [{ kind: 'refused', titles: ['Email'], reason: 'rateLimit', onSend }] });
    expect(screen.getTextContent()).toContain(t('session.planOutput.trackerMade', { made: 2, total: 3, place: 'Linear' }));
    await pressTestInstanceAsync(screen.findByTestId('plan-card-tracker-refused-send')!);
    expect(onSend).toHaveBeenCalledOnce();
});

it('leads to the tracker before an unanswered part is sent again', async () => {
    const onSend = vi.fn();
    const onOpenPlace = vi.fn();
    const screen = await mount({ made: 2, news: [{ kind: 'unknown', titles: ['Email'], onOpenPlace, onSend }] });
    await pressTestInstanceAsync(screen.findByTestId('plan-card-tracker-unknown-open')!);
    expect(onOpenPlace).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
});

it.each(['Linear (Shop)', undefined])('offers no second send for a part that already went another way, and names the place it knows: %s', async (place) => {
    const screen = await mount({ made: 2, news: [{ kind: 'alreadyCopying', titles: ['Email'], ...(place === undefined ? {} : { place }) }] });
    const words = screen.getTextContent();
    expect(words).toContain(t('session.planOutput.trackerElsewhere', { title: 'Email', count: 1, place: place ?? null }));
    expect(words.includes('Linear (Shop)')).toBe(place !== undefined);
    expect(screen.findByTestId('plan-card-tracker-alreadyCopying-send')).toBeNull();
});

it('counts several missing issues and names their Tasks, with one press for them', async () => {
    const onSend = vi.fn();
    const screen = await mount({ made: 1, news: [{ kind: 'unsent', titles: ['Sale', 'Email'], onSend }] });
    const notice = screen.getTextContent();
    expect(notice.split(t('session.planOutput.trackerMade', { made: 1, total: 3, place: 'Linear' }))).toHaveLength(2);
    expect(notice).toContain('Sale · Email');
    await pressTestInstanceAsync(screen.findByTestId('plan-card-tracker-unsent-send')!);
    expect(onSend).toHaveBeenCalledOnce();
});

it('offers no second send while the question is open, and does not say that issues are being made', async () => {
    const screen = await mount({ news: [{ kind: 'waiting' }] });
    expect(screen.findByTestId('plan-card-tracker-waiting')).not.toBeNull();
    expect(screen.findByTestId('plan-card-tracker-waiting-send')).toBeNull();
    expect(screen.getTextContent()).not.toContain(t('session.planOutput.trackerMaking'));
});

it('names each saved Task with its issue, and speaks of a tracker only where the job goes to one', async () => {
    const open = vi.fn();
    const parts = [{ taskId: 'page', title: 'Page', issue: { kind: 'made', number: 'SHOP-44' }, onOpen: open }, { taskId: 'email', title: 'Email', issue: { kind: 'missing' } }] as const;
    const screen = await renderScreen(<PlanSavedJobCard testID="job" job={{ title: 'Sale', parts, issue: { kind: 'made', number: 'SHOP-43' }, tracker: { place: 'Linear', mark: null, job: 'Sale', total: 3, made: 2 } }} />);
    expect(screen.getTextContent()).toContain('SHOP-44');
    expect(screen.getTextContent()).toContain(t('session.planOutput.trackerNoIssue'));
    await pressTestInstanceAsync(screen.findByTestId('job-part-page')!);
    expect(open).toHaveBeenCalledOnce();
    await screen.unmount();
    const plain = await renderScreen(<PlanSavedJobCard testID="job" job={{ title: 'Sale', parts: [{ taskId: 'page', title: 'Page' }] }} />);
    expect(plain.getTextContent()).not.toContain(t('session.planOutput.trackerIn', { place: 'Linear' }));
    expect(plain.getTextContent()).not.toContain(t('session.planOutput.trackerNoIssue'));
});
