import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { resolveEffectiveActionInputFields } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import type { AgentConnectedAccountPurposeTeamResourceDefault } from '@happier-dev/protocol/account/settings/connected-services';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import * as railway from '../../../../../../packages/plugins/deploy-railway/src/index';
import { act, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installPortableAccountPluginReleaseForTest } from '@/dev/testkit/harness/portableAccountPlugin';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { useActionFieldCreation } from '@/components/sessions/actions/useActionFieldCreation';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { Modal, ModalProvider } from '@/modal';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resolveDeploymentDraftOptionsMachineId } from '@/sync/ops/actions/accountActionDeps';
import { removeServerProfile } from '@/sync/domains/server/serverProfiles';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true, settleTransientConfirmations: false,
}).module);
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal as never));

afterEach(async () => {
    await act(async () => Modal.hideAll());
    standardCleanup();
});

const noChoices = () => [];

it.each([
    { railwayRole: 'member', accountMode: 'plain' },
    { railwayRole: 'owner', accountMode: 'plain' },
    { railwayRole: 'member', accountMode: 'e2ee' },
] as const)('creates and selects a Railway project for the $accountMode Team $railwayRole and refuses stale Workspace and revoked access', async ({ railwayRole, accountMode }) => {
    const { startTeamCredentialActionRuntimeFixture } = await import('../../../../../cli/src/providers/broker/teamCredentialActionRuntime.composed.testkit');
    const fixture = await startTeamCredentialActionRuntimeFixture({ personalShare: false, railwayRole, requesterMode: accountMode });
    const { shared, homeId, serverUrl, recipientCredentials, installationId, keys, railwayProvider } = fixture;
    const { token, encryption } = recipientCredentials;
    const homes = await serveActionHomes({
        homes: [{ key: 'home', serverUrl, serverIdentityId: homeId, accountId: shared.recipient.id, accountMode,
            credentials: encryption ? { token, refreshCredential: recipientCredentials.refreshCredential,
                encryption: { publicKey: encodeBase64(encryption.publicKey),
                machineKey: encodeBase64(encryption.machineKey), contentRoot: encodeBase64(encryption.contentRoot) } } : { token },
            currentAccount: true }],
        route: request => fetch(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }),
    });
    const home = homes.homes.home!;
    onTestFinished(async () => { await homes.dispose(); await removeServerProfile(home.profileId); });
    setRuntimeFetch(fetch);
    const account = await captureLazyActionAccountContext(home.id);
    onTestFinished(() => account.dispose());
    expect(await account.resolveAccountEncryption()).toMatchObject({ accountMode,
        encryption: accountMode === 'e2ee' ? expect.any(Object) : null });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: railway.manifest,
        activate: railway.activateAccount, accountLifetime: account.accountLifetime, publishProjection: true });
    onTestFinished(() => installed.dispose());
    const machineId = shared.machine.id;
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({
        id: machineId, installationId, installationMlDsa65PublicKey: encodeBase64(keys.publicKey, 'base64url'),
        storageMode: accountMode, activeAt: Date.now(),
    })]);
    const teamResource = { teamId: shared.team.id, selection: { source: 'team_resource', resourceId: shared.resource.id,
        deliveryMode: 'brokered' } } as const satisfies AgentConnectedAccountPurposeTeamResourceDefault;
    const optionsMachineId = resolveDeploymentDraftOptionsMachineId(account.accountLifetime.scope, machineId, teamResource);
    expect(optionsMachineId).toBe(machineId);
    const manifest = PluginPortableReleaseManifestV1Schema.parse(railway.manifest);
    const declarations = [{ manifest }];
    const role = manifest.contributes.actions.find(action => action.id === 'service-create');
    if (!role) throw new Error('Railway must declare the create role that owns the Project picker');
    const hints = normalizePluginActionInputHintsV2(role.inputHints, role.inputSchema, value => resolvePluginLocalizedStringV2Text(value));
    if (!hints) throw new Error('Railway must declare Project input hints');
    const inputHints = hints;
    function ProjectPicker() {
        const [values, setValues] = React.useState<Record<string, unknown>>({});
        const fields = resolveEffectiveActionInputFields({ inputHints }, values, { includeHidden: true });
        const creation = useActionFieldCreation({ enabled: true, lifetime: account.accountLifetime, account: null, teamResource,
            fields, values, declarations, brokeredWriteMachineId: optionsMachineId,
            pickerContext: { machineId: optionsMachineId, draftInput: { serverId: account.accountLifetime.scope.serverId } },
            onCreated: patch => setValues(current => ({ ...current, ...patch })) });
        const resolveOptions = creation.withCreatedChoices(noChoices);
        return <ActionInputFields fields={fields.filter(field => field.path === 'providerAccountId')} input={values} editable
            resolveChoiceAction={field => creation.choiceAction(field, resolveOptions)}
            resolveFieldOptions={resolveOptions} onPatch={setValues} />;
    }
    const screen = await renderScreen(<ModalProvider><ProjectPicker /></ModalProvider>);
    onTestFinished(() => screen.unmount());
    const pressable = (label: RegExp) => screen.findAllByType('Pressable').find(node => label.test(String(node.props.accessibilityLabel ?? '')));
    const form = () => screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(field => field.path === 'workspaceId'))!;
    const project = () => screen.findAllByType(ActionInputFields).find(node => node.props.fields.some(field => field.path === 'providerAccountId'))!;
    const projectCreates = () => railwayProvider.requests.filter(request => request.operation === 'projectCreate');
    const fillCreator = async (name: string) => {
        await pressTestInstanceAsync(pressable(/^Project:/));
        await vi.waitFor(() => expect(pressable(/^Create Railway project/)).toBeDefined());
        await pressTestInstanceAsync(pressable(/^Create Railway project/));
        await vi.waitFor(() => {
            const workspace = form()?.props.fields.find(field => field.path === 'workspaceId');
            const state = workspace && form().props.resolveFieldOptions.state?.(workspace);
            expect(state, JSON.stringify({ state,
                text: screen.getTextContent(), homeRefusals: fixture.homeRefusals, received: fixture.receivedActionIds,
            })).toMatchObject({
                status: 'ready', options: [{ value: 'railway-workshop', label: 'Workshop' }],
            });
        });
        const workspace = form().props.fields.find(field => field.path === 'workspaceId')!;
        const choice = form().props.resolveFieldOptions(workspace)[0]!;
        await act(async () => form().props.onPatch({ workspaceId: choice.value, name }));
        await screen.pressByTestIdAsync('plugin-contributed-action-form-submit');
        await vi.waitFor(() => expect(screen.findByTestId('app-shell-confirmation-confirm'), screen.getTextContent()).not.toBeNull());
        return choice;
    };
    const confirm = () => screen.pressByTestIdAsync('app-shell-confirmation-confirm');
    const expectRefusal = (code: string) => vi.waitFor(() => {
        const details = screen.findAllByType(TechnicalDetailsDisclosure).find(node =>
            node.props.testID === 'plugin-contributed-action-form-error-details');
        expect(details?.props.lines, screen.getTextContent()).toContainEqual(expect.objectContaining({ key: 'code', value: code }));
    });

    const choice = await fillCreator('Orders');
    expect(projectCreates()).toEqual([]);
    await confirm();
    await vi.waitFor(() => expect(project().props.input, screen.getTextContent()).toMatchObject({
        providerAccountId: 'railway-orders', providerEnvironment: { kind: 'native', selection: {
            projectId: 'railway-orders', environmentId: 'railway-production',
        } },
    }));
    expect(projectCreates()).toEqual([
        expect.objectContaining({ variables: { input: { name: 'Orders', workspaceId: choice.value } } }),
    ]);

    await fillCreator('Stale Workspace');
    fixture.setWorkspaceAvailable(false);
    await confirm();
    await expectRefusal('input_type_option_invalid');
    fixture.setWorkspaceAvailable(true);
    await screen.pressByTestIdAsync('plugin-contributed-action-form-cancel');

    await fillCreator('Revoked access');
    expect(await fixture.revokeAudience()).toMatchObject({ ok: true });
    await confirm();
    await expectRefusal('resource_forbidden');
    expect(projectCreates()).toHaveLength(1);
    expect(project().props.input).toMatchObject({ providerAccountId: 'railway-orders' });
}, 300_000);
