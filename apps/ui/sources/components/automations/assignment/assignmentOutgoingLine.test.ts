import { beforeAll, expect, it } from 'vitest';

import { preloadTranslations, t } from '@/text';
import { presentAssignmentOutgoing } from './assignmentOutgoingLine';

beforeAll(async () => { await preloadTranslations('en'); });

it('promises to ask only where the start asks every time', () => {
    expect(presentAssignmentOutgoing({ agentId: 'codex', mode: 'default', kind: 'asks' })?.title).toBe(t('assignmentStart.asksFirst'));
    for (const kind of ['sometimes', 'ownDefault', 'named'] as const) {
        const line = presentAssignmentOutgoing({ agentId: 'claude', mode: 'default', kind });
        expect(line?.title).toBeTruthy();
        expect(line?.title).not.toBe(t('assignmentStart.asksFirst'));
    }
});

it('says that full access does not ask', () => {
    expect(presentAssignmentOutgoing({ agentId: 'claude', mode: 'yolo', kind: 'never' })).toMatchObject({
        title: t('assignmentStart.neverAsks'), note: t('assignmentStart.neverAsksNote') });
});

it("explains Claude's Default with the Agent's own words, which may be Auto", () => {
    const line = presentAssignmentOutgoing({ agentId: 'claude', mode: 'default', kind: 'ownDefault' });
    expect(line?.note).toContain('Auto');
});
