// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChange, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { VersionVisitor } from './FlagWhy';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentFlagView } = await import('./DeploymentFlagView');
const { FlagWhy } = await import('./FlagWhy');

afterEach(() => { standardCleanup(); router.resetParams(); });

it('says who sees the flag now, and after a lost answer never that nothing has changed', async () => {
    const version = createVisitorVersion({ audience: { us: false, people: [], groups: [], share: 10 } });
    const failure = { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' } as const;
    const screen = await renderScreen(<DeploymentFlagView change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} nowMs={VISITOR_VERSIONS_NOW}
        actions={{ ...createVisitorVersionActions(), setAudience: async () => ({ status: 'answerLost', code: failure.errorCode, failure }) }} onBack={() => {}} onSelectEnvironment={() => {}} onOpenTest={() => {}} onOpenApproval={() => {}} />);
    expect(screen.getTextContent(screen.findByTestId('visitor-flag.sentence')!)).toBe(t('visitorVersions.pullShare', { count: 10 }));
    await screen.pressByTestIdAsync('visitor-flag.apply');
    expect(screen.getTextContent(screen.findByTestId('visitor-versions.effect')!)).toBe(t('visitorVersions.answerLost'));
});

it('answers why only for somebody who is named, by ID or by group', async () => {
    const version = createVisitorVersion();
    const page = (visitor: VersionVisitor) => <FlagWhy version={version} groups={[{ id: 'wholesale', name: 'Wholesale buyers' }]} visitor={visitor} onVisitorChange={() => {}} status="ready" nowMs={VISITOR_VERSIONS_NOW} onRetry={() => {}}
        answer={{ versionId: version.choices[0]!.id, reason: 'everyone', groupName: null, ranAtMs: VISITOR_VERSIONS_NOW }} />;
    const screen = await renderScreen(page({ personId: '', groupIds: [], path: '/' }));
    expect(screen.findByTestId('visitor-why.answer')).toBeNull();
    await screen.update(page({ personId: '', groupIds: ['wholesale'], path: '/' }));
    expect(screen.findByTestId('visitor-why.answer')).not.toBeNull();
    await screen.update(page({ personId: null, groupIds: [], path: '/' }));
    expect(screen.findByTestId('visitor-why.answer')).not.toBeNull();
});
