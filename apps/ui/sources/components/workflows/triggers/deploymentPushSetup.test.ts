import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1, GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { GITLAB_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { GITHUB_HOME_APP_INSTALL_PATH_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { WorkflowTriggerAddRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { buildDeploymentPushEventSeed, buildDeploymentPushFilter, buildDeploymentPushRequest } from './deploymentPushSetup';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { Modal } = await import('@/modal');
const { DeploymentPushTriggerFields, showDeploymentPushDeliveryResult } = await import('./DeploymentPushTriggerFields');

afterEach(() => {
    vi.clearAllMocks();
    return standardCleanup();
});

const config = {
  environment: { serverId: 'home', environmentId: 'staging', projectSourceId: 'source' },
  targetLinkId: 'runtime', project: { machineId: 'controller', directory: '~' },
};
const trigger = { kind: 'pluginEvent' as const, enabled: true,
  eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' },
  sourceInstanceId: 'repository', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Repository',
  observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: {
    machineId: 'controller', materializationId: 'github', pluginId: 'happier.scm.forge.github' } },
  filter: null, maximumObservationAgeMs: null };

describe('Environment push setup', () => {
  it('clears a saved branch while retaining its path filter and excluding trigger identity', () => {
    expect(buildDeploymentPushFilter('  ', { triggerId: AutomationTriggerIdSchema.parse('retained'), branch: 'main', paths: ['apps/web/**'] }))
      .toEqual({ paths: ['apps/web/**'] });
  });
  it('binds the destination while leaving SHA and request identity to the admitted event', () => {
    const request = buildDeploymentPushRequest(config, trigger, undefined, 'main');
    expect(WorkflowTriggerAddRequestV1Schema.safeParse(request).success).toBe(true);
    expect(request).toMatchObject({ project: config.project, deployment: { branch: 'main' },
      executionTarget: { kind: 'detached_run' }, inputs: { serverId: 'home', environmentId: 'staging', targetLinkId: 'runtime' },
      deploymentEnvironment: config.environment });
    expect(WorkflowTriggerAddRequestV1Schema.safeParse({
      ...request, deploymentEnvironment: { ...config.environment, environmentId: 'other' },
    }).success).toBe(false);
    expect(request.inputs).not.toHaveProperty('sha');
    expect(request.inputs).not.toHaveProperty('requestKey');
    expect(request).not.toHaveProperty('actionApproval'); // owner prepares non-production/Production default
    expect(request.target.definition.blocks).toMatchObject([{ actionId: 'deployments.deploy', input: {
      sha: { kind: 'input', name: 'sha' }, requestKey: { kind: 'input', name: 'requestKey' } } }]);
  });
  it.each(['automatic', 'ask'] as const)('saves explicit %s through the existing trigger Action', choice => {
    const request = buildDeploymentPushRequest(config, trigger, choice);
    expect(request.actionApproval).toBe(choice);
    expect(request).not.toHaveProperty('actionApprovals');
    expect(request.deployment).toEqual({});
  });
  it.each([['acme/widgets', { repository: 'acme/widgets' }], [undefined, {}]] as const)(
    'seeds the GitHub source with the Environment repository %s and names the setup in deploy terms', (repository, setupInput) => {
      const seed = buildDeploymentPushEventSeed({ ...config, ...(repository ? { repository } : {}) });
      expect(seed).toMatchObject({
        eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
        setupInput,
        heading: { title: t('workflows.examples.deployOnPush.title'), description: t('projects.deployments.pushSetupDescription') },
        allowedObservationTransports: ['checkpointedPull'],
      });
    });
  it('uses the self-managed GitLab source and preserves its durable delivery on save', () => {
    const sourceConfig = {
      ...config, repository: 'group/nested/widgets',
      provider: { kind: 'gitlab' as const, baseUrl: 'https://git.example.test/code' },
    };
    const seed = buildDeploymentPushEventSeed(sourceConfig);
    expect(seed).toMatchObject({
      eventRef: GITLAB_DEPLOYMENT_PUSH_EVENT_REF_V1,
      setupInput: { baseUrl: 'https://git.example.test/code', repository: 'group/nested/widgets' },
      requesterConnectedAccountService: GITLAB_CONNECTED_ACCOUNT_SERVICE,
      allowedObservationTransports: ['durablePush'],
    });

    const sourceInstanceId = 'gitlab:source:123';
    const gitlabTrigger = { ...trigger, eventRef: seed.eventRef, sourceInstanceId,
      observationTransport: {
        kind: 'durablePush' as const,
        webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
        endpointMaterializationRef: {
          machineId: config.project.machineId, materializationId: 'gitlab', pluginId: seed.eventRef.pluginId,
        },
        webhookRoutingSourceInstanceId: sourceInstanceId,
        setup: { kind: 'accountEndpointV1' as const, credential: 'serverGenerated' as const },
      } };
    const request = WorkflowTriggerAddRequestV1Schema.parse(buildDeploymentPushRequest(sourceConfig, gitlabTrigger));
    expect(request).toMatchObject({ deploymentEnvironment: config.environment,
      trigger: { eventRef: seed.eventRef, observationTransport: gitlabTrigger.observationTransport } });
    expect(request).not.toHaveProperty('managedGithubRepositoryId');
    if (!('inputs' in request)) throw new Error('Expected a Workflow trigger with deployment inputs');
    expect(request.inputs).not.toHaveProperty('sha');
    expect(request.inputs).not.toHaveProperty('requestKey');
  });
});

const managedPushSource = {
    ...trigger,
    eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PUSH_EVENT_LOCAL_ID_V1 },
    sourceInstanceId: 'github:repository:123',
};

describe('Deploy on push consent', () => {
    it('lets the person choose per-push approval and explains delivery before saving', async () => {
        const changeApproval = vi.fn();
        const screen = await renderScreen(React.createElement(DeploymentPushTriggerFields, {
            branch: 'main',
            environment: null,
            onBranchChange: vi.fn(),
            approval: 'automatic',
            onApprovalChange: changeApproval,
            source: managedPushSource,
        }));

        expect(screen.getTextContent()).toContain(t('projects.deployments.pushDelivery.managedOnSave'));
        expect(screen.getTextContent()).toContain(t('settingsApiTokens.grant.deployApproval.automatic'));
        expect(screen.getTextContent()).toContain(t('settingsApiTokens.grant.deployApproval.ask'));
        await screen.pressByTestIdAsync('deployment-push-approval:ask');
        expect(changeApproval).toHaveBeenCalledWith('ask');
    });

    it.each([
        ['github_administrator_evidence_unavailable', () => t('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.other')],
    ] as const)('closes the setup and says what the Home answered (%s)', async (code, sentence) => {
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({ name: 'Push', serverUrl: 'https://push-refusal.test', accountId: 'account-owner',
            serverIdentityId: 'srv_push_refusal', currentAccount: true });
        homes.answer(serverId, `POST ${GITHUB_HOME_APP_INSTALL_PATH_V1}`, { status: 409, body: { error: code } });
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Expected the push Account scope');
        const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
        const { DeploymentPushTriggerSetup } = await import('./DeploymentPushTriggerSetup');
        const close = vi.fn();
        await renderScreen(React.createElement(DeploymentPushTriggerSetup, {
            config: { hosted: true, environment: config.environment, targetLinkId: 'runtime', repository: 'acme/widgets', repositoryId: '123' },
            anchorRef: { current: null }, onRequestClose: close, accountLifetime,
        }));

        await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledWith(
            t('projects.deployments.overviewStatus.pushSetupFailed'), sentence()));
        expect(close).toHaveBeenCalledOnce();
    });

    it('says why this GitLab only asks first and keeps Automatic out of reach', async () => {
        const changeApproval = vi.fn();
        const reason = t('projects.deployments.overviewStatus.pushAccount.askOnly');
        const screen = await renderScreen(React.createElement(DeploymentPushTriggerFields, {
            branch: 'main', environment: null, onBranchChange: vi.fn(), approval: 'ask', askOnlyReason: reason,
            onApprovalChange: changeApproval, source: managedPushSource,
        }));

        expect(screen.getTextContent()).toContain(reason);
        expect(screen.findByTestId('deployment-push-approval:automatic')?.props.accessibilityState).toMatchObject({ disabled: true });
    });

    it.each([
        ['no account', []],
        ['one account', ['Work']],
        ['several accounts', ['Work', 'Personal']],
    ] as const)('chooses the GitLab account inside the setup (%s)', async (_case, names) => {
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        const { installBundledPluginUiDeclarationsForTests } = await import('@/dev/testkit/mocks/bundledPluginUiAssets');
        const { clearPluginAccountAvailabilityProjection, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest/ingest');
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/scm-gitlab/src/manifest');
        const admitted = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!admitted.ok) throw new Error('Invalid GitLab plugin manifest');
        onTestFinished(installBundledPluginUiDeclarationsForTests([{
            pluginId: GITLAB_CONNECTED_ACCOUNT_SERVICE.pluginId, pluginVersion: admitted.manifest.version, packageName: '@happier-dev/plugins-scm-gitlab',
            displayName: 'GitLab', normalizedManifest: admitted.manifest, artifactGraphs: [], entriesById: {},
        }]));
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({ name: 'Push', serverUrl: 'https://push-accounts.test', accountId: 'account-owner',
            serverIdentityId: 'srv_push_accounts', currentAccount: true });
        homes.answer(serverId, 'GET /v4/connect/qualified/accounts', { body: { service: GITLAB_CONNECTED_ACCOUNT_SERVICE,
            accounts: names.map(name => ({ ref: { service: GITLAB_CONNECTED_ACCOUNT_SERVICE, accountId: name.toLowerCase() }, displayName: name,
                status: 'connected', authenticationModeId: 'self-hosted-personal-access-token', revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                configurationReady: true, configurationRevision: null, scopes: [] })) } });
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Expected the push Account scope');
        const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
        replacePluginAccountAvailabilityProjection({ scope: accountLifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        onTestFinished(clearPluginAccountAvailabilityProjection);
        const { DeploymentPushTriggerSetup } = await import('./DeploymentPushTriggerSetup');
        const close = vi.fn();
        const repository = 'group/widgets';
        const screen = await renderScreen(React.createElement(DeploymentPushTriggerSetup, {
            config: { hosted: true, environment: config.environment, targetLinkId: 'runtime', repository, repositoryId: '123',
                provider: { kind: 'gitlab', baseUrl: 'https://git.example.test' } },
            anchorRef: { current: null }, onRequestClose: close, accountLifetime,
        }));

        const refused = t('errors.keyServiceUnavailable');
        if (names.length === 0) {
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
                t('projects.deployments.overviewStatus.pushAccount.missing', { repository })));
            expect(screen.findByTestId('deployment-push-account-connect')).toBeTruthy();
            expect(screen.findByTestId('deployment-push-branch')).toBeNull();
        } else {
            await waitForHomeGovernance(() => expect(screen.findByTestId('deployment-push-branch')).toBeTruthy());
            if (names.length > 1) {
                expect(screen.getTextContent()).not.toContain(refused);
                await chooseDropdownMenuItem(screen, 'deployment-push-account', 'personal');
            }
            // This Home offers no webhook for the chosen account: the form says so and stays open for another choice.
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(refused));
            expect(screen.getTextContent()).toContain(names.at(-1));
        }
        // One source, one When: nothing to choose, so no row for it.
        expect(screen.findByTestId('deployment-push-trigger-setup-when')).toBeNull();
        expect(close).not.toHaveBeenCalled();
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('offers only an exact branch and automatic deploys with a key shared with the Team', async () => {
        const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const homes = createHomeGovernanceHarness();
        installHomeGovernanceBoundaries(homes);
        const serverId = await homes.addHome({ name: 'Push', serverUrl: 'https://push-team.test', accountId: 'account-owner',
            serverIdentityId: 'srv_push_team', currentAccount: true });
        homes.answer(serverId, `POST ${GITHUB_HOME_APP_INSTALL_PATH_V1}`, { body: { connected: {
            webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw', sourceInstanceId: 'github:source',
            targetMaterialization: trigger.observationTransport.watcherMaterializationRef } } });
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Expected the push Account scope');
        const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
        const { DeploymentPushTriggerSetup } = await import('./DeploymentPushTriggerSetup');
        const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
        const screen = await renderScreen(React.createElement(DeploymentPushTriggerSetup, {
            config: { hosted: true, teamKey: true, environment: config.environment, targetLinkId: 'runtime', repository: 'acme/widgets', repositoryId: '123' },
            anchorRef: { current: null }, onRequestClose: vi.fn(), accountLifetime,
        }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('deployment-push-branch')).toBeTruthy());

        expect(screen.findByTestId('deployment-push-approval:ask')?.props.accessibilityState).toMatchObject({ disabled: true });
        expect(screen.getTextContent()).toContain(t('projects.deployments.overviewStatus.pushTeamKey.askUnavailable'));
        const form = () => ({
            invalid: screen.findAllByType(FieldTextInput).find(field => field.props.testID === 'deployment-push-branch')?.props.invalid === true,
            canAdd: screen.findByTestId('deployment-push-trigger-setup-submit')?.props.disabled !== true,
        });
        // Nothing is marked before the person typed anything; Add waits for a branch.
        expect(form()).toEqual({ invalid: false, canAdd: false });
        for (const [branch, exact] of [['release/*', false], ['refs/tags/v1', false], ['main', true], ['refs/heads/main', true]] as const) {
            screen.changeTextByTestId('deployment-push-branch', branch);
            await waitForHomeGovernance(() => expect(form(), branch).toEqual({ invalid: !exact, canAdd: exact }));
        }
    });

    it('does not claim direct GitHub webhook delivery for an unconfirmed durablePush draft', async () => {
        const unconfirmedPushSource = {
            ...managedPushSource,
            observationTransport: {
                kind: 'durablePush' as const, webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
                endpointMaterializationRef: trigger.observationTransport.watcherMaterializationRef,
                webhookRoutingSourceInstanceId: managedPushSource.sourceInstanceId,
            },
        };
        const unconfirmed = await renderScreen(React.createElement(DeploymentPushTriggerFields, {
            branch: 'main',
            environment: null,
            onBranchChange: vi.fn(),
            approval: 'automatic',
            onApprovalChange: vi.fn(),
            source: unconfirmedPushSource,
        }));
        expect(unconfirmed.getTextContent()).not.toContain(t('projects.deployments.pushDelivery.webhook'));
        expect(unconfirmed.getTextContent()).not.toContain(t('projects.deployments.pushDelivery.title'));
        await unconfirmed.unmount();

        const confirmed = await renderScreen(React.createElement(DeploymentPushTriggerFields, {
            branch: 'main',
            environment: null,
            onBranchChange: vi.fn(),
            approval: 'automatic',
            onApprovalChange: vi.fn(),
            source: unconfirmedPushSource,
            confirmedWebhookEndpointId: unconfirmedPushSource.observationTransport.webhookEndpointId,
        }));
        expect(confirmed.getTextContent()).toContain(t('projects.deployments.pushDelivery.webhook'));
    });

    it('shows why a private Home keeps checking GitHub Events', () => {
        showDeploymentPushDeliveryResult({ kind: 'polling', code: 'github_webhook_home_unreachable' });

        expect(Modal.alert).toHaveBeenCalledWith(t('projects.deployments.pushDelivery.saved'), expect.stringContaining(
            t('workflows.problem.githubWebhookHomeUnreachable'),
        ));
        expect(Modal.alert).toHaveBeenCalledWith(t('projects.deployments.pushDelivery.saved'), expect.stringContaining(
            t('projects.deployments.pushDelivery.polling'),
        ));
    });

    it('shows the reconnect remedy while preserving polling after a GitHub scope refusal', () => {
        showDeploymentPushDeliveryResult({
            kind: 'polling',
            code: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialScopeMissing,
        });

        expect(Modal.alert).toHaveBeenCalledWith(
            t('projects.deployments.pushDelivery.saved'),
            t('projects.deployments.pushDelivery.reconnect'),
        );
    });
});
