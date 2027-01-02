import * as React from 'react';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { WorkflowActionLeafV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';

// Only the Home's HTTP and the platform are replaced; the stores, the deployment reader and the editor stay real.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const executorBridge = await loadVitestModuleForNodeRequire(
    new URL('../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url), () => import('@/sync/ops/actions/defaultActionExecutor'));
afterAll(() => executorBridge.dispose());
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
const { WorkflowActionBlockEditor } = await import('./WorkflowActionBlockEditor');
const { t } = await import('@/text');
const { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

const HOME = 'srv_step_app';
const ROOT = '/v1/deployments/environments';
const FIELD = 'editor-action-ship-field';
const APP = `${FIELD}-environmentId-app`;
const TARGET = `${FIELD}-targetLinkId-target`;
const literal = (value: string) => ({ kind: 'literal', value }) as const;
let homeId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

beforeEach(async () => {
    await homes.reset();
    homeId = await homes.addHome({ name: 'Home', serverUrl: 'https://step-app.test', accountId: 'account-a', serverIdentityId: HOME, accountEncryptionMode: 'plain', currentAccount: true });
    const machines = [['machine-a', 'Berlin'], ['machine-b', 'Oslo']].map(([id, displayName]) => ({
        ...createPlainMachineRowFixture({ id: id!, accountId: 'account-a', machine: createMachineFixture({ id: id!, activeAt: Date.now(), metadata: createMachineMetadataFixture({ displayName }) }) }), presenceProtocolVersion: 1 as const }));
    homes.answer(homeId, 'GET /v1/machines', { body: machines });
    for (const machine of machines) homes.answer(homeId, `GET /v1/machines/${machine.id}`, { body: { machine } });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://step-app.test', accountId: 'account-a', serverIdentityId: HOME,
        credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) }, request: homes.request });
});
afterEach(async () => {
    await standardCleanup();
    if (connection) { await connection.dispose(); connection = null; installHomeGovernanceBoundaries(homes); }
});

const runtimeLink = (environmentId: string, id: string, machineId: string) => ({
    targetLink: createDeploymentTargetLinkHeaderV1({ id, environmentId, machines: [machineId], contentArtifactId: `content-${id}`,
        members: [{ machineId, installationId: `installation-${machineId}`, state: 'active' }] }),
});

/** Two apps of one Home; the second runs on as many computers as it is given. */
async function answerApps(shopMachines: readonly string[] = ['machine-a']) {
    const apps = [
        { id: 'env-blog', name: 'Blog', links: [runtimeLink('env-blog', 'link-blog', 'machine-a')] },
        { id: 'env-shop', name: 'Shop', links: shopMachines.map(machineId => runtimeLink('env-shop', `link-${machineId}`, machineId)) },
    ].map(({ id, name, links }) => ({ name, links, environment: createDeploymentEnvironmentHeaderV1({ id, serverId: HOME, contentArtifactId: `content-${id}`,
        owner: { kind: 'account', accountId: 'account-a' }, runtimeTargetLinkId: links[0]!.targetLink.id }) }));
    const account = await captureLazyActionAccountContext(homeId);
    try {
        for (const { name, environment } of apps) await account.createArtifactDocument({
            artifactId: environment.contentArtifactId!,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name },
            body: JSON.stringify({ ...createDeploymentEnvironmentDetailV1({ environment }).content, name }),
        });
        for (const { targetLink } of apps.flatMap(({ links }) => links)) await account.createArtifactDocument({
            artifactId: targetLink.contentArtifactId!,
            header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Own server' },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1().targetLinks[0]!.content),
        });
    } finally { account.dispose(); }
    homes.answer(homeId, ROOT, { body: { ok: true, items: apps.map(({ environment }) => environment), nextCursor: null } });
    for (const { environment, links } of apps) homes.answer(homeId, `${ROOT}/${environment.id}`, { body: { ok: true, environment,
        targetLinks: links.map(({ targetLink }) => targetLink) } });
}

async function openStep(input: WorkflowActionLeafV1['input'], actionId = 'deployments.deploy', editable = true) {
    const initial = { kind: 'action', id: 'ship', actionId, input } as WorkflowActionLeafV1;
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'ship', name: 'Ship', definition: createWorkflowDefinitionFixture({ blocks: [initial] }) });
    let saved = initial;
    function Editor() {
        const [block, setBlock] = React.useState(initial);
        return <WorkflowActionBlockEditor block={block} draft={draft} selected={editable} editable={editable} ordinal={1} total={1} actions={[]}
            onSelect={() => {}} testIDPrefix="editor" onChangeBlock={next => { saved = next; setBlock(next); }} />;
    }
    const screen = await renderScreen(<Editor />);
    const menu = (testID: string) => screen.findAllByType(DropdownMenu).find(node => node.props.testID === testID);
    return { screen, menu,
        open: (testID: string) => act(async () => menu(testID)!.props.onOpenChange(true)),
        titles: (testID: string) => (menu(testID)?.props.items as readonly { title: string }[] | undefined)?.map(item => item.title),
        row: (key: string) => screen.findByTestId(`${FIELD}-${key}`),
        issue: () => { const line = screen.findByTestId(`${FIELD}-environmentId-issue`); return line ? screen.getTextContent(line) : null; },
        savedStep: () => buildWorkflowDefinitionCandidate({ ...draft, blocks: [saved] }).blocks[0] };
}

it('chooses an app by name and fills its Home and target', async () => {
    await answerApps();
    const step = await openStep({});
    // Home and target come with the app, so neither asks for an id of its own.
    expect(step.row('serverId')).toBeNull();
    expect(step.row('targetLinkId')).toBeNull();
    await step.open(APP);
    await vi.waitFor(() => expect(step.titles(APP)).toEqual(['Blog', 'Shop']));
    await chooseDropdownMenuItem(step.screen, APP, 'env-shop');
    expect(step.savedStep()).toMatchObject({ input: { serverId: literal(HOME), environmentId: literal('env-shop'), targetLinkId: literal('link-machine-a') } });
});

it('gives an Action without a target only the values it takes', async () => {
    await answerApps();
    const step = await openStep({}, 'deployments.domains.list');
    await step.open(APP);
    await vi.waitFor(() => expect(step.titles(APP)).toEqual(['Blog', 'Shop']));
    await chooseDropdownMenuItem(step.screen, APP, 'env-shop');
    expect((step.savedStep() as WorkflowActionLeafV1).input).toEqual({ serverId: literal(HOME), environmentId: literal('env-shop') });
});

it('reads a saved app by its name in a step nobody edits', async () => {
    await answerApps();
    const step = await openStep({ serverId: literal(HOME), environmentId: literal('env-shop'), targetLinkId: literal('link-machine-a') }, 'deployments.deploy', false);
    await vi.waitFor(() => expect(step.screen.getTextContent(step.row('environmentId')!)).toContain('Shop'));
    expect(step.screen.getTextContent()).not.toContain('env-shop');
    expect(step.screen.getTextContent()).not.toContain(HOME);
});

it('says that a removed app is gone, keeps what was saved and lets another be chosen', async () => {
    await answerApps();
    homes.answer(homeId, `${ROOT}/env-old`, { status: 404, body: { ok: false, error: 'deployment_unavailable' } });
    const gone = { serverId: literal(HOME), environmentId: literal('env-old'), targetLinkId: literal('link-old') };
    const step = await openStep(gone);
    await vi.waitFor(() => expect(step.issue()).toBe(t('workflows.page.blocks.appGone')));
    expect(step.titles(APP)).toEqual([t('common.unavailable')]);
    expect(step.savedStep()).toMatchObject({ input: gone });
    await step.open(APP);
    await vi.waitFor(() => expect(step.titles(APP)).toEqual([t('common.unavailable'), 'Blog', 'Shop']));
    await chooseDropdownMenuItem(step.screen, APP, 'env-blog');
    expect(step.savedStep()).toMatchObject({ input: { environmentId: literal('env-blog'), targetLinkId: literal('link-blog') } });
    await vi.waitFor(() => expect(step.issue()).toBeNull());
});

it('does not call an app gone after a failed read, and reads it again once the field is opened', async () => {
    await answerApps();
    homes.answer(homeId, `${ROOT}/env-shop`, { status: 503, body: { error: 'unavailable' } });
    const step = await openStep({ serverId: literal(HOME), environmentId: literal('env-shop') });
    await vi.waitFor(() => expect(step.titles(APP)).toEqual([t('common.unavailable')]));
    expect(step.issue()).toBeNull();
    expect(step.screen.findAllByType(ValueFieldSelect).find(field => field.props.testID === APP)!.props.invalid).toBe(false);
    await answerApps();
    await step.open(APP);
    await vi.waitFor(() => expect(step.titles(APP)).toEqual(['Blog', 'Shop']));
    await act(async () => step.menu(APP)!.props.onOpenChange(false));
    await vi.waitFor(() => expect(step.titles(APP)).toEqual(['Shop']));
});

it('asks for the target by name only where the app has several', async () => {
    await answerApps(['machine-a', 'machine-b']);
    const step = await openStep({ serverId: literal(HOME), environmentId: literal('env-shop'), targetLinkId: literal('link-machine-a') });
    await vi.waitFor(() => expect(step.titles(TARGET)).toEqual(['Berlin', 'Oslo']));
    await chooseDropdownMenuItem(step.screen, TARGET, 'link-machine-b');
    expect(step.savedStep()).toMatchObject({ input: { environmentId: literal('env-shop'), targetLinkId: literal('link-machine-b') } });
});

it('keeps a value from an earlier step, with its Home and target to fill in', async () => {
    await answerApps();
    const step = await openStep({ serverId: literal(HOME), environmentId: { kind: 'input', name: 'app' } });
    expect(step.menu(APP)).toBeUndefined();
    expect(step.row('serverId')).not.toBeNull();
    expect(step.savedStep()).toMatchObject({ input: { environmentId: { kind: 'input', name: 'app' } } });
});
