// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorChanges, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

import type { DeploymentVersionView } from './deploymentVersionViews';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentTestsView } = await import('./DeploymentTestsView');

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
    expect(words).toContain(t('visitorVersions.chosenTitle', { version: 'A' }));
    expect(words).toContain(t('visitorVersions.stayedTitle'));
    expect(words).not.toContain(t('visitorVersions.waitsForStart'));
});
