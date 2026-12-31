// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChanges, createVisitorReading, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionView } from './deploymentVersionViews';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentTestsView, deploymentTestEntries } = await import('./DeploymentTestsView');
const { versionName, versionValueWords } = await import('./versionWords');

afterEach(() => { standardCleanup(); router.resetParams(); });

it('says in the list what was chosen, instead of asking to start a finished test', async () => {
    const [first, change] = createVisitorChanges();
    const version = change!.environments[0]!;
    const original = version.choices.find((choice) => choice.original)!;
    const kept = version.choices.find((choice) => !choice.original)!;
    const ended = (keptVersionId: string): DeploymentVersionView => ({ ...version, test: { ...version.test!, state: 'kept', endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId } });
    const screen = await renderScreen(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[
        { change: change!, version: ended(kept.id) },
        { change: { ...change!, key: first!.key }, version: ended(original.id) },
    ]} />);
    const words = screen.getTextContent();
    expect(words).toContain(t('visitorVersions.keptName', { name: versionName(kept) || versionValueWords(kept.value) }));
    expect(words).toContain(t('visitorVersions.stayedTitle'));
    expect(words).not.toContain(t('visitorVersions.waitsForStart'));
});

it('lets someone take the old code out from a finished test', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const done: DeploymentVersionView = { ...version, test: {
        ...version.test!, state: 'kept', endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId: version.choices.find((choice) => !choice.original)!.id,
    } };
    const onTakeOut = vi.fn();
    const screen = await renderScreen(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible
        entries={[{ change, version: done }]} onOpen={() => {}} onTakeOut={onTakeOut} removable={new Set([change.key])} />);
    expect(screen.getTextContent()).toContain(t('visitorVersions.oldVersionInCode'));
    await screen.pressByTestIdAsync(`visitor-tests.${change.key}.takeOut`);
    expect(onTakeOut).toHaveBeenCalledWith(change.key);
    await screen.update(<DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} onTakeOut={onTakeOut} removable={new Set([change.key])}
        entries={[{ change, version: { ...done, test: { ...done.test!, keptVersionId: version.choices.find((choice) => choice.original)!.id } } }]} />);
    expect(screen.getTextContent()).toContain(`${t('visitorVersions.newVersionsInCode')} ${t('visitorVersions.takeThemOut')}`);
});

it('leaves a test the results already closed out of what waits for somebody', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const comparison = { testId: 'test-1', round: 1, allocationRevision: 1, readAt: VISITOR_VERSIONS_NOW, case: 'too-few' as const, keepVersion: null, qualifyingVersions: [],
        gaps: [], versions: [], arrival: [], display: [], goals: [], limits: [], cohorts: [] };
    const over = (kind: 'ask' | 'record'): DeploymentVersionView => ({ ...version, test: { ...version.test!, state: 'decide', reading: { state: 'settled', choice: { kind }, comparison, measures: {} } } });
    const page = (kind: 'ask' | 'record') => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: over(kind) }]} readings={{ [change.key]: createVisitorReading('too-few') }} />;
    const screen = await renderScreen(page('ask'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.waitsForYou'));
    await screen.update(page('record'));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.waitsForYou'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.resFew'));
});

it('says in the list when only new visitors get today’s version until somebody chooses', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const page = (endsAtMs?: number) => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: { ...version, test: { ...version.test!, state: 'decide', ...(endsAtMs === undefined ? {} : { endsAtMs }) } } }]} />;
    const screen = await renderScreen(page());
    expect(screen.getTextContent()).toContain(t('visitorVersions.untilYouChoose', { version: t('visitorVersions.backToday') }));
    await screen.update(page(VISITOR_VERSIONS_NOW + 86_400_000));
    expect(screen.getTextContent()).toContain(t('visitorVersions.newUntilYouChoose', { version: t('visitorVersions.backToday') }));
});

it('says that everything stayed as it was only where a stop gave people back what they had', async () => {
    const change = createVisitorChanges()[1]!;
    const version = change.environments[0]!;
    const stopped = (versionId: string): DeploymentVersionView => {
        const test = { ...version.test!, state: 'stopped' as const, endedAtMs: VISITOR_VERSIONS_NOW };
        return { ...version, test, serving: { ...version.serving, rules: [{ id: 'everyone', kind: 'everyone', versionId, off: versionId !== 'original' }],
            test: { id: test.id, ruleId: 'everyone', shares: [...test.shares], allocationRevision: 1, round: 1, startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null, state: 'stopped', endedAtMs: VISITOR_VERSIONS_NOW, keptVersionId: null } } };
    };
    const page = (versionId: string) => <DeploymentTestsView nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} entries={[{ change, version: stopped(versionId) }]} />;
    const screen = await renderScreen(page('original'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.stoppedRow'));
    // B was out for everybody and nobody had kept it: the stop brought the original.
    await screen.update(page('b'));
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.stoppedRow'));
    expect(screen.getTextContent()).toContain(t('visitorVersions.histStopped'));
});

it('lists a Project test in each Environment where it runs and preserves the Insights scope', () => {
    const change = createVisitorChanges()[1]!;
    const production = { ...change.environments[0]!, environmentId: 'production' };
    const preview = { ...production, environmentId: 'preview', changedAtMs: production.changedAtMs + 1 };
    const flag = { ...production, test: null };
    const changes = [{ ...change, environments: [production, preview] },
        { ...change, key: 'flag', environments: [flag] }];

    expect(deploymentTestEntries(changes).map(({ change, version }) => [change.key, version.environmentId]))
        .toEqual([[change.key, 'preview'], [change.key, 'production']]);
    expect(deploymentTestEntries(changes, 'production').map(({ version }) => version.environmentId))
        .toEqual(['production']);
});
