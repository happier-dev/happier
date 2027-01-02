// @vitest-environment jsdom
import * as React from 'react';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { VISITOR_CONNECTED_RELEASES } from '@/dev/testkit/fixtures/visitorConnectedReleasesFixtures';
import { createVisitorFlags, VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { createDeploymentReadTransport } from '../deploymentReadTransport';
import type { ConnectedReleaseSnapshot } from './connectedReleaseRead';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
const transport = vi.hoisted(() => ({
    readEnvironment: vi.fn<ReturnType<typeof createDeploymentReadTransport>['readEnvironment']>(),
    listVersionRows: vi.fn<ReturnType<typeof createDeploymentReadTransport>['listVersionRows']>(),
}));
vi.mock('../deploymentReadTransport', async importOriginal => ({
    ...await importOriginal<typeof import('../deploymentReadTransport')>(),
    createDeploymentReadTransport: () => transport,
}));
// PostHog and the Home's account list: what lies outside the App.
const posthog = vi.hoisted(() => ({ accounts: vi.fn(), list: vi.fn(), set: vi.fn() }));
vi.mock('../deploymentPosthogProjects', async importOriginal => ({
    ...await importOriginal<typeof import('../deploymentPosthogProjects')>(),
    createDeploymentPosthogReleaseTransport: () => posthog,
}));

const { t } = await import('@/text');
const { DeploymentFlagsView } = await import('./DeploymentFlagsView');

afterEach(() => { standardCleanup(); router.resetParams(); vi.clearAllMocks(); });

const SECTION = 'visitor-flags.posthog';
const [flag] = VISITOR_CONNECTED_RELEASES;
const failure = { class: 'action', code: 'posthog_unavailable', retryable: true } as const;
const ready = (rows: ConnectedReleaseSnapshot['rows'], hasMore = false): ConnectedReleaseSnapshot => ({ status: 'ready', rows, hasMore, readingMore: false });
const presses = () => ({ onMore: vi.fn(), onRetry: vi.fn(), onConnect: vi.fn(), onOpen: vi.fn() });
const view = (read: ConnectedReleaseSnapshot, pressed = presses(), mayChange = true) => <DeploymentFlagsView changes={createVisitorFlags()} nowMs={VISITOR_VERSIONS_NOW} visible onOpen={() => {}}
    {...(mayChange ? { onNew: () => {} } : {})} connected={{ environment: { id: 'env-production', name: 'Production', production: true }, read, ...pressed }} />;

it('lists the flags of PostHog for their Environment alone, each decided there', async () => {
    const pressed = presses();
    const rules = { ...flag, id: '20', title: 'Gift wrapping', sharePercent: null };
    const screen = await renderScreen(view(ready([flag, rules]), pressed));
    const column = (id: string, environment: string) => screen.getTextContent(screen.findByTestId(`${SECTION}.${id}.${environment}`)!);
    expect(column('18', 'env-production')).toBe(t('visitorVersions.ofHundred', { count: 25 }));
    expect(column('18', 'env-test')).toBe('');
    expect(column('20', 'env-production')).toBe(t('visitorVersions.connectedRules'));
    const section = screen.findByTestId(SECTION)!;
    expect(screen.getTextContent(section).split(t('visitorVersions.connectedDecidedThere'))).toHaveLength(3);
    expect(section.findAll((node) => node.props?.accessibilityRole === 'switch' || node.props?.role === 'switch')).toHaveLength(0);
    await screen.pressByTestIdAsync(`${SECTION}.18`);
    expect(pressed.onOpen).toHaveBeenCalledExactlyOnceWith(flag);
    expect(screen.getTextContent(screen.findByTestId(`${SECTION}.sentence`)!)).toBe(t('visitorVersions.connectedChange'));
    await screen.update(view(ready([flag]), pressed, false));
    expect(screen.getTextContent(screen.findByTestId(`${SECTION}.sentence`)!)).toBe(t('visitorVersions.connectedLook'));
});

it('says what stands in the way, each with its own next step', async () => {
    const pressed = presses();
    const screen = await renderScreen(view({ status: 'none', rows: [] }, pressed));
    const sentence = () => screen.getTextContent(screen.findByTestId(`${SECTION}.sentence`)!);
    expect(screen.findByTestId(SECTION)).toBeNull();
    await screen.update(view({ status: 'loading', rows: [] }, pressed));
    expect(screen.findByTestId(`${SECTION}.loading`)).not.toBeNull();
    await screen.update(view({ status: 'notConnected', rows: [] }, pressed));
    expect(sentence()).toBe(t('visitorVersions.connectedNotConnected'));
    await screen.pressByTestIdAsync(`${SECTION}.connect`);
    expect(pressed.onConnect).toHaveBeenCalledOnce();
    await screen.update(view({ status: 'noAccess', rows: [], projectName: 'Shop' }, pressed));
    expect(sentence()).toBe(t('visitorVersions.connectedNoAccess', { project: 'Shop' }));
    await screen.update(view({ status: 'unavailable', rows: [flag], failure }, pressed));
    expect(screen.findByTestId(`${SECTION}.18`)).not.toBeNull();
    await screen.pressByTestIdAsync(`${SECTION}.retry`);
    expect(pressed.onRetry).toHaveBeenCalledOnce();
    await screen.update(view(ready([flag], true), pressed));
    await screen.pressByTestIdAsync(`${SECTION}.more`);
    expect(pressed.onMore).toHaveBeenCalledOnce();
    await screen.update(view(ready([]), pressed));
    expect(screen.findByTestId(`${SECTION}.empty`)).not.toBeNull();
});

async function openPage(input: Readonly<{ chosen: boolean; visible?: boolean; changeKey?: string }>) {
    const { DeploymentVersionsPage } = await import('./DeploymentVersionsPage');
    const environmentId = 'env-production';
    const projectSourceId = `project-${input.chosen}-${input.changeKey ?? 'list'}-${input.visible ?? true}`;
    const lifetime: ServerAccountScopeLifetime = { scope: { serverId: 'home', accountId: 'account-owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const account = { service: { pluginId: 'posthog', localId: 'posthog' }, accountId: 'nora' };
    posthog.accounts.mockResolvedValue([account]);
    posthog.list.mockResolvedValue({ kind: 'page', nextCursor: null, rows: [{ id: '18', title: 'Quicker checkout', provider: 'posthog', url: 'https://us.posthog.com/project/7/feature_flags/18',
        state: 'enabled', flagId: '18', flagVersion: '4', flagEnabled: true, audience: { kind: 'rules', rules: [{ rolloutPercentage: 25, conditions: [] }] } }] });
    transport.listVersionRows.mockResolvedValue({ ok: true, value: { items: [] } });
    // Without a project, somebody who may make flags is asked for a first one instead of seeing a list.
    const header = createDeploymentEnvironmentHeaderV1({ id: environmentId, projectSourceId });
    const base = createDeploymentEnvironmentDetailV1({ environment: { ...header, capabilities: { ...header.capabilities, deploy: input.chosen } }, targetLinks: [] });
    transport.readEnvironment.mockResolvedValue({ ok: true, value: { ...base, content: { ...base.content!,
        ...(input.chosen ? { posthogProject: { origin: 'https://us.posthog.com', projectId: '7', name: 'Shop', account, chooserAccountId: 'account-owner' } } : {}) } } });
    const open = vi.fn();
    const screen = await renderScreen(<DeploymentVersionsPage lifetime={lifetime} projectSourceId={projectSourceId} environmentId={environmentId}
        lens="flags" changeKey={input.changeKey} demand={{ mounted: true, visible: input.visible ?? true, focused: true }} open={open} />);
    await act(async () => {});
    return { screen, open };
}

it('opens the list for somebody whose only flags stand in PostHog, and nothing of it where no project was chosen', async () => {
    const { screen, open } = await openPage({ chosen: true });
    await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(SECTION)).not.toBeNull(); });
    await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(`${SECTION}.18`)).not.toBeNull(); });
    await screen.pressByTestIdAsync(`${SECTION}.18`);
    const path = open.mock.calls[0]![0] as string;
    await screen.unmount();
    const { readDeploymentInsightsPath } = await import('../deploymentInsightsNavigation');
    const opened = readDeploymentInsightsPath(path);
    const page = await openPage({ chosen: true, changeKey: 'key' in opened ? opened.key as string : undefined });
    await vi.waitFor(async () => { await act(async () => {}); expect(page.screen.findByTestId('visitor-flag.posthog')).not.toBeNull(); });
    expect(page.screen.getTextContent(page.screen.findByTestId('visitor-flag.posthog.share')!)).toBe(t('visitorVersions.ofHundred', { count: 25 }));
    await page.screen.unmount();
    posthog.accounts.mockClear();
    const without = await openPage({ chosen: false });
    expect(without.screen.findByTestId(SECTION)).toBeNull();
    expect(posthog.accounts).not.toHaveBeenCalled();
    await without.screen.unmount();
});
