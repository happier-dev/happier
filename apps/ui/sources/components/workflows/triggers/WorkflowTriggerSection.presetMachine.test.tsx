import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { describeManagedCreation } from '@/components/settings/machines/managed/managedCreationPresentation';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createBrokerRentalEntryFixture, createBrokerRentalOfferFixture } from '@/dev/testkit/fixtures/brokerRentalOfferFixture';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { NewSessionAutomationSentence } from '@/components/sessions/new/components/NewSessionAutomationSentence';
import { describeScheduledPresetRule, formatRetentionDuration } from '@/components/settings/machines/managed/managedRetentionPresentation';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

import { WorkflowBlockActionsMenu } from '../editor/WorkflowBlockActionsMenu';
import { WorkflowTriggerSection } from './WorkflowTriggerSection';
import { createWorkflowTriggerIncompleteSeed } from './workflowTriggerStarts';

const push = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push } }).module);

const homeId = 'srv_trigger_preset';
// The installed App's own release record of its Home's Broker.
const config = vi.hoisted(() => ({ pin: undefined as import('@/sync/runtime/appConfig').AppConfig['happierCloudBrokerPin'] }));
vi.mock('@/sync/runtime/appConfig', async original => {
    const module = await original<typeof import('@/sync/runtime/appConfig')>();
    return { ...module, loadAppConfig: () => ({ ...module.loadAppConfig(), happierCloudBrokerPin: config.pin }) };
});
const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
let homes: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
afterEach(async () => {
    await standardCleanup();
    await homes?.dispose();
    homes = undefined;
    config.pin = undefined;
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
});

const presetFixture = (more: Partial<Parameters<typeof createPlainManagedMachinePresetFixture>[0]> = {}) => createPlainManagedMachinePresetFixture({ id: 'preset-one', homeId, revision: 1, name: 'B cloud',
    owner: { kind: 'account', accountId: 'owner' }, launch: { provider, schemaVersion: 1, name: 'B cloud', choices: {} },
    retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, ...more });
const placement = { kind: 'preset', homeId, presetId: 'preset-one' } as const;
/** The Home serves the saved preset, and no computer made from it. */
async function servePreset(preset = presetFixture(), rental?: ReturnType<typeof createBrokerRentalOfferFixture>) {
    homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://trigger-preset.test', serverIdentityId: homeId, accountId: 'owner',
            ...(rental ? { accountMode: 'e2ee' as const } : {}) }],
        route: request => request.path === '/v1/machines/presets/get' ? Response.json({ kind: 'found', preset })
            : request.path === '/v1/machines/managed/actions/list' ? Response.json({ machines: [] })
                : rental && request.path.startsWith('/v1/machines/managed/cloud-computers') ? Response.json(rental) : undefined,
    });
    if (rental) config.pin = { v: 1, homeId, homeOrigin: 'https://trigger-preset.test', brokerId: 'private-broker', proofLifetimeMs: 55_000,
        wrappingKey: { keyId: 'key', publicKey: 'key' }, rentalReceiptPublicKey: 'key' } as never;
}
const shows = (screen: Awaited<ReturnType<typeof renderScreen>>, line: string) => waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(line));

const computer = (id: string, state: Readonly<Record<string, unknown>> = {}) => ManagedMachineV1Schema.parse({
    id: `managed-${id}`, homeId, custodianAccountId: 'owner', enrolledMachineId: id,
    launch: { provider, schemaVersion: 1, name: id, choices: {} }, homePower: true,
    preset: { id: 'preset-one', revision: 1, contentEncryptionMode: 'plain' },
    resource: { contributionRef: provider, schemaVersion: 1, value: { id } },
    allocation: 'bound', creationState: 'active', desired: 'suspend', desiredWhen: 'now', intentRevision: 2,
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
    observation: { availability: 'present', power: 'suspended', storage: 'retained', observedAt: 1 }, ...state });

/** A Workflow that runs on a saved cloud computer alone, with a repository event already picked. */
async function openOnPreset(machines: readonly ReturnType<typeof computer>[], awake: readonly string[] = []) {
    const preset = createPlainManagedMachinePresetFixture({ id: 'preset-one', homeId, revision: 1, name: 'B cloud',
        owner: { kind: 'account', accountId: 'owner' }, launch: { provider, schemaVersion: 1, name: 'B cloud', choices: {} } });
    homes = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://trigger-preset.test', serverIdentityId: homeId, accountId: 'owner' }],
        route: request => {
            if (request.path === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset });
            if (request.path === '/v1/machines/managed/actions/list') return Response.json({ machines });
            if (request.path === '/v1/machines/managed/actions/get') return Response.json({ items: machines.map(read => ({ managedId: read.id, read })) });
            return undefined;
        },
    });
    const serverId = homes.homes.a!.id;
    const rows = machines.flatMap(({ enrolledMachineId: id }) => id ? [createAnsweredMachineFixture({ id,
        active: awake.includes(id), activeAt: awake.includes(id) ? Date.now() : 1, metadata: { host: id, displayName: id } as never })] : []);
    getStorage().setState({ machines: Object.fromEntries(rows.map(row => [row.id, row])),
        machineListByServerId: { [serverId]: rows }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const incomplete = createWorkflowTriggerIncompleteSeed({ eventSeed: {
        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' }, setupInput: {} } })!;
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" presentation="sentence" set={null}
        accountLifetime={captureActiveServerAccountScopeLifetime()} draft={{ adds: [], updates: {}, removes: [] }} onChangeDraft={vi.fn()}
        status="ready" onRetry={vi.fn()} stepsUnsaved whereSummary={null} inputs={[]}
        whereTarget={{ directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: 'preset-one' } }}
        incomplete={{ state: incomplete, onChange: vi.fn() }} />);
    const foot = async () => {
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'p-sentence-add-trigger-menu')!;
        await act(async () => { menu.props.onOpenChange(true); });
        return () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'p-sentence-add-trigger-menu')!.props.footer as React.ReactElement<{ children?: React.ReactNode }>;
    };
    return { screen, serverId, foot };
}

it('starts the preset\'s sleeping computer from the trigger that waits for it', async () => {
    const { screen, foot } = await openOnPreset([computer('guest')]);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children)
            .toBe(t('workflows.triggers.card.pluginTriggersUnavailable', { machine: 'guest' }));
        expect(screen.findByTestId('p-triggers-pending-reason-action')?.props.accessibilityLabel).toBe(t('managedMachines.actions.start'));
    });
    const footer = await foot();
    const menuFoot = await renderScreen(footer());
    expect(menuFoot.getTextContent()).toContain(t('workflows.triggers.card.pluginTriggersUnavailable', { machine: 'guest' }));
    expect(menuFoot.findByTestId('p-triggers-add-source-action')).not.toBeNull();
    await menuFoot.unmount();
    // This Home refuses the start: the same line says so and offers it again.
    await screen.pressByTestIdAsync('p-triggers-pending-reason-action');
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children).toContain(t('common.requestFailed'));
        expect(screen.findByTestId('p-triggers-pending-reason-action')?.props.accessibilityLabel).toBe(t('common.retry'));
    });
});

it('reads the plugin triggers of the preset\'s awake computer rather than of a sleeping one', async () => {
    const { screen, foot } = await openOnPreset([computer('asleep'), computer('awake', { desired: 'start',
        observation: { availability: 'present', power: 'running', storage: 'retained', observedAt: 1 } })], ['awake']);
    const footer = await foot();
    await waitForHomeGovernance(() => expect(footer()?.props.children).toBe(t('workflows.triggers.card.pluginTriggersUnavailable', { machine: 'awake' })));
    expect(screen.findByTestId('p-triggers-pending-reason-action')).toBeNull();
});

it('says that a preset without a computer has no plugin triggers yet, and makes one from the preset', async () => {
    const { screen, serverId, foot } = await openOnPreset([]);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children).toBe(t('workflows.triggers.card.pluginTriggersNeedComputer'));
        expect(screen.findByTestId('p-triggers-pending-reason-action')?.props.accessibilityLabel).toBe(t('managedMachines.creation.create'));
    });
    expect((await foot())()).toBeTruthy();
    await screen.pressByTestIdAsync('p-triggers-pending-reason-action');
    expect(push).toHaveBeenCalledWith(`/settings/machines/add/${encodeURIComponent('happier.machine.e2b/e2b')}?serverId=${encodeURIComponent(serverId)}&presetId=preset-one`);
});

it('says that the preset\'s computer is still being made instead of offering another', async () => {
    const making = computer('new', { enrolledMachineId: undefined, desired: 'start', resource: undefined, allocation: 'may-exist',
        homePower: undefined, observation: undefined });
    const { screen } = await openOnPreset([making]);
    await waitForHomeGovernance(() => expect(screen.findByTestId('p-triggers-pending-reason-text')?.props.children).toBe(describeManagedCreation(making).line));
    expect(screen.findByTestId('p-triggers-pending-reason-action')).toBeNull();
});

it.each(['sentence', 'list'] as const)('says where a new schedule runs and the rule its computers follow before it is saved (%s)', async (presentation) => {
    await servePreset();
    const draft: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = { updates: {}, removes: [], adds: [{ clientId: 'once',
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 3_600_000 } } }] };
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" {...(presentation === 'sentence' ? { presentation } : {})} set={null}
        accountLifetime={captureActiveServerAccountScopeLifetime()} draft={draft} onChangeDraft={vi.fn()}
        status="ready" onRetry={vi.fn()} whereSummary={null} inputs={[]} whereTarget={{ directory: '~', sessionPlacement: placement }} />);
    if (presentation === 'sentence') await screen.pressByTestIdAsync('p-sentence-trigger:new:once-detail');
    else await act(async () => screen.findAllByType(WorkflowBlockActionsMenu)[0]!.props.actions
        .find((action: { id: string }) => action.id === 'open').onSelect());
    expect(screen.findHostByTestId('p-trigger-runs-on')).not.toBeNull();
    await shows(screen, describeScheduledPresetRule(presetFixture(), ['suspend', 'delete']));
});

it.each(['sentence', 'list'] as const)('says what each Run costs where a trigger is saved on a computer its Runs make, beside no other rule (%s)', async (presentation) => {
    await servePreset({ ...presetFixture(), workflowRunEndEffect: 'keep' });
    const draft: React.ComponentProps<typeof WorkflowTriggerSection>['draft'] = { updates: {}, removes: [], adds: [{ clientId: 'once',
        trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 3_600_000 } } }] };
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" {...(presentation === 'sentence' ? { presentation } : {})} set={null}
        accountLifetime={captureActiveServerAccountScopeLifetime()} draft={draft} onChangeDraft={vi.fn()}
        status="ready" onRetry={vi.fn()} whereSummary={null} inputs={[]} whereTarget={{ directory: '~', sessionPlacement: placement }} />);
    // Nothing is opened: the line is on the page itself, also where the trigger runs in the workflow's own place.
    await waitForHomeGovernance(() => expect(screen.findByTestId('p-trigger-computer-cost')).not.toBeNull());
    await shows(screen, t('cloudComputers.eachRunMakes'));
    expect(screen.getTextContent()).toContain(t('cloudComputers.staysAfterRun'));
    expect(screen.getTextContent()).not.toContain(describeScheduledPresetRule(presetFixture(), ['suspend', 'delete']));
});

it.each([
    ['a schedule', { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: 3_600_000, timezone: null, scheduleExpr: null } }, true],
    ['a session', { kind: 'sessionLifecycle', enabled: true, events: ['parentTurnCompleted'],
        subject: { kind: 'session', serverId: 'srv_00000000000000000000000000000000', sessionId: 'session' }, policy: { kind: 'currentTurn', sourceTurnId: 'turn' } }, false],
] as const)('says how long a Run\'s computer is kept and how many hours it uses at most where %s starts it (%#)', async (_name, trigger, isSaid) => {
    await servePreset({ ...presetFixture({ launch: undefined, funding: { kind: 'home', size: 'small' } }), workflowRunEndEffect: 'keep' },
        createBrokerRentalOfferFixture([createBrokerRentalEntryFixture({ id: 'boat', signedBy: 'operator' })]));
    const draft = { updates: {}, removes: [], adds: [{ clientId: 'one', trigger }] } as unknown as React.ComponentProps<typeof WorkflowTriggerSection>['draft'];
    const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="p" set={null}
        accountLifetime={captureActiveServerAccountScopeLifetime()} draft={draft} onChangeDraft={vi.fn()}
        status="ready" onRetry={vi.fn()} whereSummary={null} inputs={[]} whereTarget={{ directory: '~', sessionPlacement: placement }} />);
    await waitForHomeGovernance(() => expect(homes!.requests.some(request => request.path.startsWith('/v1/machines/managed/cloud-computers'))).toBe(true));
    await shows(screen, t('cloudComputers.yourHours'));
    const line = t('cloudComputers.runComputerKeptFor', { duration: formatRetentionDuration(24 * 3_600_000), hours: '12' });
    if (isSaid) return shows(screen, line);
    expect(screen.findByTestId('p-trigger-computer-cost-limit')).toBeNull();
});

it('says the preset\'s rule in the composer\'s sheet for a scheduled new session, not for this session', async () => {
    await servePreset();
    const sheet = () => <NewSessionAutomationSentence maxHeight={640} titled onAddThisSession={vi.fn()} onDone={vi.fn()} onCancel={vi.fn()}
        newSession={{ availability: 'available', triggers: [], replaceTriggers: vi.fn(), readPrompt: () => 'Check the inbox', openEditor: () => null,
            presetPlacement: placement }} />;
    const screen = await renderScreen(sheet());
    const rule = describeScheduledPresetRule(presetFixture(), ['suspend', 'delete']);
    await shows(screen, rule);
    const target = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'new-session-automation-in-menu')!;
    await act(async () => { target().props.onSelect('thisSession'); });
    expect(screen.getTextContent()).not.toContain(rule);
});
