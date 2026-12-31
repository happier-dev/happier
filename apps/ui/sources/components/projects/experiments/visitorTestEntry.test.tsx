import { expect, it, vi } from 'vitest';

import { createSettledVisitorReading, createVisitorChanges, createVisitorTestDates, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { t } = await import('@/text');
const { visitorTestEntry } = await import('./visitorTestEntry');

const facts = { id: 'one', nowMs: VISITOR_VERSIONS_NOW };

it('says what a finished test kept and what that brought', () => {
    const change = createVisitorChanges()[0]!;
    const version = change.environments[0]!;
    const [original, better] = version.choices;
    const reading = createSettledVisitorReading('one-winner', version.choices.map((choice) => choice.id), version.test!.id);
    const kept = (keptVersionId: string) => visitorTestEntry({
        change,
        version: { ...version, test: { ...version.test!, ...createVisitorTestDates(true), state: 'kept', keptVersionId,
            reading: { ...reading, choice: { kind: 'keep', versionId: keptVersionId } } } },
    }, facts);
    const words = kept(reading.comparison.keepVersion ?? better!.id).line!;
    expect(words).not.toBe(t('visitorVersions.untilYouChoose', { version: t('visitorVersions.backToday') }));
    expect(words).toContain('Sign-ups');
    expect(kept(original!.id).line).toBe(`${t('visitorVersions.stayedTitle')}.`);
});

it('counts a test that begins on its day as under way, and one that needs somebody as waiting', () => {
    const change = createVisitorChanges()[2]!;
    const version = change.environments[0]!;
    const inState = (state: 'planned' | 'draft') => visitorTestEntry({ change, version: { ...version, test: { ...version.test!, state } } }, facts);
    expect(inState('planned')).toMatchObject({ state: 'running', now: t('visitorVersions.planned') });
    expect(inState('draft')).toMatchObject({ state: 'waiting', line: t('visitorVersions.readyRow') });
});
