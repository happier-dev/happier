// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createManyVisitorFlags, createVisitorFlags, createVisitorVersion, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const { t } = await import('@/text');
const { DeploymentFlagsView } = await import('./DeploymentFlagsView');
const { VersionsToolbar } = await import('./VersionsToolbar');

afterEach(() => { standardCleanup(); router.resetParams(); });

it('puts many flags into sections and piles, removes a pile in one go, and finds a flag under each app that asks', async () => {
    const removed: (readonly string[])[] = [];
    const flags = createManyVisitorFlags().map((flag, index, all) => index < all.length - 1 ? flag
        : { ...flag, environments: flag.environments.map((version) => ({ ...version, audience: { ...version.audience, share: 100 } })) });
    const screen = await renderScreen(<DeploymentFlagsView changes={flags} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} onAskAgent={() => {}} onRemoveFromCode={(keys) => removed.push(keys)} />);
    expect(screen.getTextContent(screen.findByTestId('visitor-flags.removable')!)).toContain('Nine can go out of the code');
    expect(screen.getTextContent()).toContain('Remove all nine…');
    await screen.pressByTestIdAsync('visitor-flags.removable.act');
    expect(removed).toHaveLength(1);
    expect(removed[0]).toHaveLength(9);

    const filters = () => screen.tree.findByType(VersionsToolbar).props.filters as React.ComponentProps<typeof VersionsToolbar>['filters'];
    expect(filters().map((filter) => filter.id)).toEqual(['state', 'app', 'person']);
    const rows = () => flags.filter((flag) => screen.findByTestId(`visitor-flags.${flag.key}`)).map((flag) => flag.title);
    const both = flags.find((flag) => (flag.environments.at(-1)?.askedBy?.length ?? 0) > 1)!;
    for (const app of ['website', 'server']) {
        await act(async () => { filters()[1]!.onChange(app); });
        expect(screen.findByTestId('visitor-flags.removable')).toBeNull();
        expect(rows()).toContain(both.title);
        expect(rows()).toEqual(flags.filter((flag) => flag.environments.at(-1)?.askedBy?.some((kind) => kind === app)).map((flag) => flag.title));
    }
    await screen.pressByTestIdAsync('visitor-flags.clear');
    expect(screen.findByTestId('visitor-flags.removable')).not.toBeNull();
    // Everybody has had it for four days only: neither a flag for some nor one that can go.
    await act(async () => { filters()[0]!.onChange('everybody'); });
    expect(rows()).toEqual([flags.at(-1)!.title]);
});

it('classifies a flag as staying when Test kept it and Production did not', async () => {
    const flags = createManyVisitorFlags();
    const [first, ...others] = flags;
    const test = createVisitorVersion({
        environmentId: 'env-test', environmentName: 'Test', production: false, keptOnPurpose: true,
    });
    const kept = { ...first!, environments: [createVisitorVersion(), test] };
    const screen = await renderScreen(<DeploymentFlagsView changes={[kept, ...others]} nowMs={VISITOR_VERSIONS_NOW}
        visible onOpen={() => {}} />);
    const filters = screen.tree.findByType(VersionsToolbar).props.filters as React.ComponentProps<typeof VersionsToolbar>['filters'];
    await act(async () => filters[0]!.onChange('stays'));
    expect(screen.findByTestId(`visitor-flags.${kept.key}`)).not.toBeNull();
});

it('shows five of a long section and the rest when asked, and keeps the columns of a few', async () => {
    const [flag] = createVisitorFlags();
    const flags = Array.from({ length: 8 }, (_, index) => ({ ...flag!, key: `flag-${index}`, title: `Flag ${index}` }));
    const view = (changes: typeof flags) => <DeploymentFlagsView changes={changes} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}} />;
    const screen = await renderScreen(view(flags));
    expect(screen.findByTestId('visitor-flags.flag-5')).toBeNull();
    await screen.pressByTestIdAsync('visitor-flags.all.run');
    expect(screen.findByTestId('visitor-flags.flag-7')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('Test');
    await screen.update(view(flags.slice(0, 3)));
    expect(screen.getTextContent()).toContain('Test');
    expect(screen.getTextContent()).not.toContain(t('visitorVersions.someSeeIt'));
});
