import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { DeploymentDeployInputV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentEnvironmentCreatePreviewV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900, scale: 1, fontScale: 1, listeners: new Set<() => void>() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
  Dimensions: {
    get: () => ({ width: viewport.width, height: viewport.height, scale: 1, fontScale: 1 }),
    addEventListener: (_event: string, listener: () => void) => {
      viewport.listeners.add(listener);
      return { remove: () => viewport.listeners.delete(listener) };
    },
  },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const routerMock = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { NewAppScreen } = await import('./NewAppScreen');
// The screen loads this step on demand; loading it here keeps its first import out of the flow's waits.
await import('./NewAppDeploySteps');
const { newAppDialogPresentation } = await import('./newAppPresentation');
const { CustomModal } = await import('@/modal/components/CustomModal');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { resolveActionsSettingsV1FromState } = await import('@/sync/domains/settings/actionsSettings');
const { storage } = await import('@/sync/domains/state/storageStore');
const { t } = await import('@/text');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(() => standardCleanup());

async function answerRunningDeployment(
  serverId: string,
  account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>,
  ids: { deploymentId: string; environmentId: string; targetLinkId: string },
) {
  const artifactId = `${ids.deploymentId}-receipt`;
  const { deployment, content } = createDeploymentReceiptDetailV1({
    deployment: {
      ...createDeploymentReceiptHeaderV1({ id: ids.deploymentId, environmentId: ids.environmentId,
        targetLinkId: ids.targetLinkId, state: 'running', settledAtMs: undefined }),
      contentArtifactId: artifactId,
    },
  });
  await account.createArtifactDocument({ artifactId,
    header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Production' }, body: JSON.stringify(content) });
  homes.answer(serverId, `GET /v1/deployments/environments/${ids.environmentId}/deployments`, {
    body: { ok: true, items: [deployment], nextCursor: null },
  });
  homes.answer(serverId, `GET /v1/deployments/receipts/${ids.deploymentId}`, {
    body: { ok: true, deployment },
  });
}

describe('Deploy an app’s ask in its own sheet (NewAppScreen in the modal card)', () => {
  it.each(['deploys', 'adds the value'] as const)('shows the whole ask once its footer stands and again as a phone sheet, then %s (UI-FIDELITY-R5 D1, D3)', async (answer) => {
    const homeId = `srv_${(answer === 'deploys' ? '7' : '8').repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Deploy ask', serverUrl: `https://new-app-deploy-ask-${answer === 'deploys' ? 1 : 2}.test`,
      accountId: 'alice', serverIdentityId: homeId, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
      id: 'created-environment', projectSourceId: 'created-project', revision: 1, serverId: homeId, controllerMachineId: 'runtime' }) });
    const environment = detail.environment;
    const link = detail.targetLinks[0]!.targetLink;
    const deployed: unknown[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      homes.answer(serverId, `GET ${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: {
        ok: true, environment, targetLinks: detail.targetLinks.map(item => item.targetLink) } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: environment.id, projectSourceId: environment.projectSourceId, revision: 1, runtimeTargetLinkId: link.id };
        } });
      // The Machine's review: the real receiving executor prepares it, refuses the unreviewed press with it and admits the
      // reviewed one; only the native preparation and the rollout itself are the daemon's, behind this boundary.
      let prepared = DeploymentDeployInputV1Schema.parse({ serverId: homeId, environmentId: environment.id,
        expectedRevision: environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
        requestKey: 'prepared-request', contentArtifactId: environment.contentArtifactId,
        contentHeaderVersion: environment.contentHeaderVersion, contentBodyVersion: environment.contentBodyVersion });
      const review = DeploymentReviewV1Schema.parse({ inspection: 'complete', environment: { id: environment.id, name: 'Production' },
        revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` }, machineId: 'runtime',
        services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: null,
          healthcheck: 'absent', ports: [], mounts: [] }],
        risks: [{ kind: 'missing_reboot_restart_policy', service: 'web' }],
        // What `projectOwnServerDeploymentReview` reports for a name the Compose file reads and nothing sets.
        variableUseWarnings: [{ kind: 'unboundVariable', name: 'DB_PASSWORD' }],
        target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } });
      const { createUiActionAutomationPortV1 } = await import('@/sync/ops/actions/actionAutomations');
      const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
        actionAutomations: createUiActionAutomationPortV1(account),
        resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: environment.id } }),
        prepareDeploymentAction: async ({ input }) => ({ input: 'contentArtifactId' in input ? input : prepared,
          preview: projectNativeJsonValueForTransport(review) }),
        deploymentAction: async (_actionId, input) => {
          deployed.push(input);
          const deploymentId = 'first-deploy';
          await answerRunningDeployment(serverId, account, { deploymentId, environmentId: environment.id, targetLinkId: link.id });
          return { ok: true, environmentId: environment.id, revision: 2, deploymentId, deploymentRevision: 1, state: 'running' };
        },
      }));
      const boundary = await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime',
        installationId: 'runtime-installation', actionId: 'deployments.deploy', tokenEpoch: 0,
        deploymentSource: { id: environment.projectSourceId, revision: 1 },
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
        execute: async (input, transport) => {
          // The Home's issuer names the candidate it published for this press; the preparation reviews that one.
          const publication = transport.authorization.binding.deploymentCandidatePublication;
          if (publication && deployed.length === 0) prepared = { ...prepared, contentArtifactId: publication.contentArtifactId };
          if (!('authentication' in transport.authorization.binding)) throw new Error('Expected Home Account admission');
          const result = await receiver.execute('deployments.deploy', input, {
            surface: transport.invocation.surface,
            authority: transport.invocation.authority === 'present_user'
              ? resolveInvocationAuthority({ credential: transport.authorization.binding.authentication.kind,
                surface: transport.invocation.surface, actionId: 'deployments.deploy' }) : transport.invocation.authority,
            actionCaller: transport.invocation.caller,
            actionsSettings: resolveActionsSettingsV1FromState({ settings: await account.readSettings() }),
            presentUserConfirmation: transport.invocation.presentUserConfirmation,
            serverId, serverIdentityId: homeId, runtimeAccountId: account.accountId,
            externalActionTarget: transport.target, externalActionExecutionAuthorization: transport.authorization,
            originalActionEnvelope: transport.envelope, actionRequestId: transport.requestId,
            signExternalActionApprovalInput: ({ actionId, input, target, requesterConfirmation, sessionTargetsV1 }) =>
              boundary.signApprovalInput({ authorizationToken: transport.authorization.token, actionId, input, target,
                ...(requesterConfirmation ? { requesterConfirmation } : {}), ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }),
          });
          return result.ok ? result.result : result;
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);

      // The DOM's own scroll is the platform boundary; each entry keeps what the sheet's footer held when it ran.
      const reveals: boolean[] = [];
      const scrolls: ('ask' | 'top')[] = [];
      let footerShowsDiscard = () => false;
      const config = { id: 'new-app', type: 'custom' as const, component: NewAppScreen, props: {}, ...newAppDialogPresentation() };
      const screen = await renderScreen(<CustomModal visible onClose={() => {}} config={config as never} />, {
        createNodeMock: element => {
          const id = (element.props as { testID?: unknown }).testID;
          return id === 'project-deployments.draft.deployAsk.host'
            ? { scrollIntoView: () => { reveals.push(footerShowsDiscard()); scrolls.push('ask'); } }
            : id === 'modal-card-body-scroll' ? { scrollTo: () => { scrolls.push('top'); } } : null;
        },
      });
      const shown = (id: string) => screen.findByTestId(id);
      footerShowsDiscard = () => shown('project-deployments.draft.deployAsk.discard') !== null;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      const type = (id: string, value: string) => act(async () => {
        screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!.props.onChangeText(value);
      });
      await settle(() => expect(shown('newApp.built.compose'), screen.getTextContent()).not.toBeNull());
      await screen.pressByTestIdAsync('newApp.built.compose');
      await screen.pressByTestIdAsync('newApp.continue');
      await settle(() => expect(shown('project-deployments.draft.continue')?.props.disabled, screen.getTextContent()).toBe(false));
      await screen.pressByTestIdAsync('project-deployments.draft.continue');
      await settle(() => expect(shown('project-deployments.draft.project.newName')).not.toBeNull());
      await type('project-deployments.draft.project.newName', 'storefront');
      await type('project-deployments.draft.composeDocument', 'services:\n  web:\n    image: nginx\n    environment:\n      DB_PASSWORD: ${DB_PASSWORD}\n');
      await settle(() => expect(shown('project-deployments.draft.deploy')?.props.disabled).toBe(false));
      expect(reveals).toEqual([]);
      await screen.pressByTestIdAsync('project-deployments.draft.deploy');
      await settle(() => expect(shown('project-deployments.draft.deployAsk'), screen.getTextContent()).not.toBeNull());
      // The unset variable is in the ask itself, not only behind Technical details (SEC-BATCH-AK K4).
      expect(screen.getTextContent()).toContain(t('projects.deployments.editors.composeVariableUnbound', { count: 1 }));
      expect(screen.getTextContent()).toContain(joinHappierFacts('DB_PASSWORD', t('newApp.deploy.askRemedy.unbound_variable')));
      // The footer grows by Discard after the ask opens, which would cover the ask's last line: it is shown once the footer stands.
      await settle(() => expect(reveals).toEqual([true]));
      // The ask belongs to Setup's own screen: the card never goes back to the top of the form after showing it.
      expect(scrolls.at(-1)).toBe('ask');

      // The same open dialog becomes the phone's sheet: shorter and narrower, so the ask is brought back into view.
      await act(async () => {
        Object.assign(viewport, { width: 390, height: 844 });
        for (const listener of [...viewport.listeners]) listener();
      });
      await settle(() => expect(reveals.length).toBeGreaterThan(1));
      expect(reveals.every(Boolean)).toBe(true);

      if (answer === 'adds the value') {
        // The saved Environment's own Variables form opens with the missing name filled in; nothing deploys meanwhile.
        const { inlineAddDraftKey, INLINE_ADD_OPEN, INLINE_ADD_SUGGESTED_NAME, useInlineAddDraftField } =
          await import('@/components/projects/deployments/inlineAddDraft');
        await screen.pressByTestIdAsync('project-deployments.draft.deployAsk.variables');
        await settle(() => expect(JSON.stringify([...routerMock.spies.push.mock.calls, ...routerMock.spies.replace.mock.calls]))
          .toMatch(/deploymentEnvironment=created-environment&deploymentTab=variables/u));
        const { renderHook } = await import('@/dev/testkit');
        const key = inlineAddDraftKey(account.accountLifetime.scope, environment.id, 'variables');
        const form = await renderHook(() => [useInlineAddDraftField(key, INLINE_ADD_OPEN, null)[0],
          useInlineAddDraftField(key, INLINE_ADD_SUGGESTED_NAME, null)[0]]);
        expect(form.getCurrent()).toEqual(['secret', 'DB_PASSWORD']);
        expect(deployed).toEqual([]);
        await screen.unmount();
        return;
      }
      await screen.pressByTestIdAsync('project-deployments.draft.deploy');
      await settle(() => expect(deployed, screen.getTextContent()).toHaveLength(1));
      // A Compose app has no branch to name, so the running head says what went where.
      await settle(() => expect(screen.getTextContent()).toContain(t('newApp.deploy.liveDeploying', { name: 'storefront' })));
      expect(screen.getTextContent()).toContain(t('newApp.deploy.setupTitle', { name: 'Production', target: 'tester.local' }));
      // While it runs the footer says Close and Cancel deploy, not Done (R6-LIVE N1).
      await settle(() => expect(shown('newApp.deploy.live.cancel')).not.toBeNull());
      const titles = (id: string) => screen.findAllByType(RoundButton).filter(node => node.props.testID === id).map(node => node.props.title);
      expect(titles('newApp.deploy.live.cancel')).toEqual([t('projects.deployments.receipt.cancelAnyway')]);
      expect(titles('project-deployments.draft.done')).toEqual([t('common.close')]);
      expect(screen.getTextContent()).toContain(t('newApp.keepsGoing'));
      await screen.unmount();
    } finally { account.dispose(); storage.setState(previous); Object.assign(viewport, { width: 1440, height: 900 }); }
  });

  it('keeps what was entered in Setup when Back goes to the source step, until another source is chosen', async () => {
    const homeId = `srv_${'8'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Back keeps', serverUrl: 'https://new-app-back-keeps.test',
      accountId: 'alice', serverIdentityId: homeId, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      homes.answer(serverId, `GET ${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const config = { id: 'new-app', type: 'custom' as const, component: NewAppScreen, props: {}, ...newAppDialogPresentation() };
      const screen = await renderScreen(<CustomModal visible onClose={() => {}} config={config as never} />);
      const shown = (id: string) => screen.findByTestId(id);
      const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      const type = (id: string, value: string) => act(async () => { field(id).props.onChangeText(value); });
      const toSetup = async () => {
        await screen.pressByTestIdAsync('newApp.continue');
        await settle(() => expect(shown('project-deployments.draft.continue')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('project-deployments.draft.continue');
        await settle(() => expect(shown('project-deployments.draft.project.newName')).not.toBeNull());
      };
      const toSource = async () => {
        await screen.pressByTestIdAsync('newApp.back');
        await settle(() => expect(shown('project-deployments.draft.continue')).not.toBeNull());
        await screen.pressByTestIdAsync('newApp.back');
        await settle(() => expect(shown('newApp.continue')).not.toBeNull());
      };
      await settle(() => expect(shown('newApp.built.compose'), screen.getTextContent()).not.toBeNull());
      await screen.pressByTestIdAsync('newApp.built.compose');
      await toSetup();
      const compose = 'services:\n  web:\n    image: nginx\n';
      await type('project-deployments.draft.project.newName', 'storefront');
      await type('project-deployments.draft.composeDocument', compose);
      await toSource();
      await toSetup();
      expect(field('project-deployments.draft.project.newName').props.value).toBe('storefront');
      expect(field('project-deployments.draft.composeDocument').props.value).toBe(compose);
      // Another source is another app: it starts empty.
      await toSource();
      await screen.pressByTestIdAsync('newApp.built.image');
      await toSetup();
      expect(field('project-deployments.draft.project.newName').props.value).toBe('');
      expect(field('project-deployments.draft.imageName').props.value).toBe('');
      await screen.unmount();
    } finally { account.dispose(); storage.setState(previous); }
  });

  // Finding 87: Back led to Where ("Nothing is created yet") and its Continue straight to the same error again.
  it('goes Back from a failed first deploy to Setup, changes the saved Environment there and deploys that one again', async () => {
    const homeId = `srv_${'6'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Deploy again', serverUrl: 'https://new-app-deploy-again.test',
      accountId: 'alice', serverIdentityId: homeId, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
      id: 'created-environment', projectSourceId: 'created-project', revision: 1, serverId: homeId, controllerMachineId: 'runtime' }) });
    const link = detail.targetLinks[0]!.targetLink;
    const machine = { machineId: 'runtime', installationId: 'runtime-installation', tokenEpoch: 0 };
    let creates = 0;
    const updates: unknown[] = [];
    const deploys: unknown[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      homes.answer(serverId, `GET ${AUTOMATION_ACTION_INDEX_HTTP_PATH_V1}`, { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: {
        ok: true, environment: detail.environment, targetLinks: [] } });
      await account.createArtifactDocument({ artifactId: detail.environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }, body: JSON.stringify(detail.content) });
      await answerExternalActionAccountForHome(homes, serverId, { ...machine, actionId: 'deployments.environments.create', execute: input => {
        if (typeof input === 'object' && input !== null && 'mode' in input) {
          const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
            DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
            contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
        }
        creates++;
        return { ok: true, environmentId: detail.environment.id, projectSourceId: detail.environment.projectSourceId, revision: 1, runtimeTargetLinkId: link.id };
      } });
      await answerExternalActionAccountForHome(homes, serverId, { ...machine, actionId: 'deployments.environments.update', execute: input => {
        updates.push(input);
        return { ok: true, environmentId: detail.environment.id, revision: 2 };
      } });
      await answerExternalActionAccountForHome(homes, serverId, { ...machine, actionId: 'deployments.deploy',
        deploymentSource: { id: detail.environment.projectSourceId, revision: 1 },
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
        execute: async input => {
          deploys.push(input);
          if (deploys.length === 1) return { ok: false, errorCode: 'deployment_invalid', error: 'deployment_invalid', effectAttempted: false };
          const deploymentId = 'second-try';
          await answerRunningDeployment(serverId, account, { deploymentId, environmentId: detail.environment.id, targetLinkId: link.id });
          return { ok: true, environmentId: detail.environment.id, revision: 2, deploymentId, deploymentRevision: 1, state: 'running' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const config = { id: 'new-app', type: 'custom' as const, component: NewAppScreen, props: {}, ...newAppDialogPresentation() };
      const screen = await renderScreen(<CustomModal visible onClose={() => {}} config={config as never} />);
      const shown = (id: string) => screen.findByTestId(id);
      const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      const type = (id: string, value: string) => act(async () => { field(id).props.onChangeText(value); });
      await settle(() => expect(shown('newApp.built.compose'), screen.getTextContent()).not.toBeNull());
      await screen.pressByTestIdAsync('newApp.built.compose');
      await screen.pressByTestIdAsync('newApp.continue');
      await settle(() => expect(shown('project-deployments.draft.continue')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('project-deployments.draft.continue');
      await settle(() => expect(shown('project-deployments.draft.project.newName')).not.toBeNull());
      await type('project-deployments.draft.project.newName', 'storefront');
      await type('project-deployments.draft.composeDocument', 'services:\n  web:\n    image: nginx:wrong\n');
      await settle(() => expect(shown('project-deployments.draft.deploy')?.props.disabled).toBe(false));
      await screen.pressByTestIdAsync('project-deployments.draft.deploy');
      await settle(() => expect(screen.getTextContent()).toContain(t('projects.deployments.receipt.couldntDeployApp', { app: 'storefront' })));

      await screen.pressByTestIdAsync('newApp.back');
      // Setup again, as it was filled in, and the footer says what is true.
      const saved = t('projects.deployments.deployEnvironmentSaved', { name: 'Production' });
      await settle(() => expect(shown('project-deployments.draft.deploy')?.props.disabled, screen.getTextContent()).toBe(false));
      expect(shown('project-deployments.draft.continue')).toBeNull();
      expect(field('project-deployments.draft.composeDocument').props.value).toContain('nginx:wrong');
      expect(screen.getTextContent()).toContain(saved);
      expect(screen.getTextContent()).not.toContain(t('newApp.deploy.nothingCreated'));

      await type('project-deployments.draft.composeDocument', 'services:\n  web:\n    image: nginx:stable\n');
      await screen.pressByTestIdAsync('project-deployments.draft.deploy');
      await settle(() => expect(deploys, screen.getTextContent()).toHaveLength(2));
      expect(creates).toBe(1);
      expect(updates).toEqual([expect.objectContaining({ environmentId: 'created-environment', expectedRevision: 1 })]);
      expect(deploys[1]).toMatchObject({ environmentId: 'created-environment', targetLinkId: link.id });
      await settle(() => expect(screen.getTextContent()).toContain(t('newApp.deploy.liveDeploying', { name: 'storefront' })));
      await screen.unmount();
    } finally { account.dispose(); storage.setState(previous); }
  });
});
