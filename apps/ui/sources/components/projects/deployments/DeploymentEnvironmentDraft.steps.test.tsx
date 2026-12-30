import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DeploymentTemplateV1 } from '@happier-dev/protocol/registries';
import { DEPLOY_HOST_DOCKER_ITEM } from '@happier-dev/protocol/deployments/deployHostReadiness';
import { OWN_SERVER_DEPLOYMENT_TARGET_V1 } from '@happier-dev/deployments';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MACHINE_OWNER_SHARE_REQUIRED } from '@happier-dev/protocol/machines/machineAccessV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { SavedSecretPickerModal } from '@/components/ui/forms/valueRefs/SavedSecretPickerModal';
import { HappyError } from '@/utils/errors/errors';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
  act,
  createMachineFixture,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  createAccountTokenForTests,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

const { focusedInput } = vi.hoisted(() => ({ focusedInput: vi.fn() }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock, createFocusableTextInputMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    TextInput: createFocusableTextInputMock(() => {}, props => focusedInput(props.testID)),
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { alwaysOnAccountPlanFixture } from '@/dev/testkit/fixtures/alwaysOnAccountPlan';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } =
  await import('./DeploymentEnvironmentDraft');
type DeploymentDraftFrame =
  import('./DeploymentEnvironmentDraft').DeploymentDraftFrame;
type DeploymentDraftSteps =
  import('./DeploymentEnvironmentDraft').DeploymentDraftStepsHost;
const { useDeploymentProjectChoice } =
  await import('./DeploymentProjectChoice');
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } =
  await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { t: translate } = await import('@/text');
const { DeploymentApprovalReviewV1Schema } = await import('@happier-dev/protocol/deployments/deploymentReviewV1');
const { PageHeader } = await import('@/components/ui/layout/PageHeader');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const { createDeploymentActions } = await import('./deploymentActions');
const { answerExternalActionAccountForHome } =
  await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const {
  DeploymentEnvironmentCreateInputV1Schema,
  DeploymentEnvironmentCreatePreviewV1Schema,
  DeploymentEnvironmentCreateIntentInputV1Schema,
} = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
const { createRegistryHostV1 } = await import('@happier-dev/protocol/registries');
const { ModalRoutePresentationContext } = await import('@/modal/context/ModalRoutePresentationContext');
await import('@/sync/ops/actions/defaultActionExecutor');

describe('Environment draft hosted as steps (Deploy an app: Where → Setup, whose one press creates and deploys)', () => {
  it.each([
    { scenario: 'plain retry', mode: 'plain', reason: 'deployment_image_pull_denied', selects: true },
    { scenario: 'encrypted retry refused again', mode: 'e2ee', reason: 'deployment_image_pull_denied', selects: true },
    { scenario: 'invalid registry secret', mode: 'plain', reason: 'deployment_image_pull_denied', selects: true },
    { scenario: 'dismissed picker', mode: 'plain', reason: 'deployment_image_pull_denied', selects: false },
    { scenario: 'failed binding write', mode: 'plain', reason: 'deployment_image_pull_denied', selects: true },
    { scenario: 'not found', mode: 'plain', reason: 'deployment_image_not_found', selects: false },
    { scenario: 'untyped denial', mode: 'plain', reason: null, selects: false },
    { scenario: 'compose app', mode: 'plain', reason: 'deployment_image_pull_denied', selects: false },
  ] as const)('recovers a saved image app after Deploy preparation ($scenario)', async ({ scenario, mode, reason, selects }) => {
    const identity = `srv_${'c'.repeat(32)}`;
    const accountId = 'alice';
    const secret = new Uint8Array(32).fill(27);
    const serverId = await homes.addHome({ name: 'Image deploy', serverUrl: 'https://draft-steps-registry.test', accountId: 'alice',
      serverIdentityId: identity, currentAccount: true, accountEncryptionMode: mode,
      ...(mode === 'e2ee' ? { credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(secret, 'base64url') } } : {}) });
    if (mode === 'e2ee') homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
      body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: identity, accountId }),
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { Modal } = await import('@/modal');
    vi.spyOn(Modal, 'show').mockReturnValue('registry-picker');
    const modalShow = vi.mocked(Modal.show<typeof SavedSecretPickerModal>);
    const modalHide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
    const frames: DeploymentDraftFrame[] = [];
    const writes: unknown[] = [];
    const created: unknown[] = [];
    const project = scenario === 'not found' ? { id: 'saved-project', name: 'Team project', revision: 1,
      owner: { kind: 'team' as const, teamId: 'publisher-team' }, audience: [], createdByAccountId: 'colleague' } : null;
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'saved-image', revision: 3, projectSourceId: 'saved-project',
      controllerMachineId: 'runtime', runtimeTargetLinkId: 'saved-runtime-link', serverId: identity });
    const refusalCode = reason ? 'native_failed' : 'deployment_image_pull_denied';
    const refusal = new HappyError(refusalCode, false, { code: refusalCode, effectAttempted: false,
      ...(reason ? { details: { kind: 'deploymentImageResolutionFailure', service: 'app', reason,
        ...(mode === 'plain' ? { reference: 'ghcr.io/acme/app:1' } : {}) } } : {}) });
    const deploy = vi.fn<ReturnType<typeof createDeploymentActions>['deploy']>().mockRejectedValueOnce(refusal);
    if (mode === 'e2ee') deploy.mockRejectedValue(refusal);
    else if (scenario === 'invalid registry secret') deploy.mockRejectedValue(new HappyError('deployment_registry_secret_invalid', false,
      { code: 'deployment_registry_secret_invalid', effectAttempted: false }));
    else deploy.mockResolvedValue({ ok: true, environmentId: environment.id, revision: 4, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: project ? [project] : [],
        coverage: { complete: true, nextCursor: null } } });
      if (project) homes.answer(serverId, `GET /v1/projects/sources/${project.id}`, { body: { ok: true, source: project, canManage: true } });
      if (project) homes.answer(serverId, 'GET /v1/deployments/environments', {
        body: { ok: true, items: [], coverage: 'complete', nextCursor: null },
      });
      homes.answer(serverId, 'GET /v1/deployments/environments/saved-image', { body: { ok: true, environment, targetLinks: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          if (intent.mode !== 'preview') {
            created.push(intent);
            return { ok: true, environmentId: environment.id, revision: environment.revision,
              projectSourceId: environment.projectSourceId, runtimeTargetLinkId: environment.runtimeTargetLinkId };
          }
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...intent, mode: 'apply', controllerMachineId: 'runtime' },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.bindings.set', tokenEpoch: 0,
        failure: () => scenario === 'failed binding write'
          ? { errorCode: 'secret_missing', error: 'secret_missing', effectAttempted: false } : null,
        execute: input => {
          writes.push(input);
          return { ok: true, environmentId: environment.id, revision: 4 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const actions = { ...createDeploymentActions(account.accountLifetime), deploy };
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function ImageDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: !project,
          initialProjectSourceId: project?.id, initialNewProjectName: 'Image app' });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind={scenario === 'compose app' ? 'compose' : 'image'} phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<ImageDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
      const row = 'project-deployments.draft.registrySignIn';
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      if (scenario === 'compose app') {
        await act(async () => field('project-deployments.draft.composeDocument').props.onChangeText('services:\n  app:\n    image: ghcr.io/acme/app:1\n'));
      } else {
        await act(async () => field('project-deployments.draft.imageName').props.onChangeText('ghcr.io/acme/app:1'));
        await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('8080'));
      }
      await settle(() => expect(frame().primary.disabled).toBe(false));
      expect(screen.findByTestId(row)).toBeNull();
      await act(async () => frame().press());
      await settle(() => expect(screen.findByTestId('project-deployments.draft.progress.failed')).not.toBeNull());
      expect(created).toHaveLength(1);
      if (project) expect(created[0]).toMatchObject({ projectSourceId: project.id, expectedOwner: project.owner });
      expect(deploy).toHaveBeenCalledTimes(1);
      expect(writes).toEqual([]);
      if (reason !== 'deployment_image_pull_denied' || scenario === 'compose app') {
        expect(screen.findByTestId(row)).toBeNull();
        return;
      }
      expect(screen.findByTestId(row)).not.toBeNull();
      expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.progress.failed')
        ?.props.title).toContain('may need a sign-in or may not exist');
      const signIn = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === row)!;
      expect(signIn.props.title).toBe('Sign in to ghcr.io');
      expect(signIn.props.reason).toBe('Save it as user name:access token. For example, octocat:your token.');
      const choose = async () => {
        await act(async () => screen.pressByTestId(`${row}.choose`));
        const picker = modalShow.mock.calls.at(-1)?.[0];
        if (!picker?.props || !picker.onRequestClose) throw new Error('Expected the registry secret picker');
        return { chrome: picker.chrome, props: picker.props, onRequestClose: picker.onRequestClose };
      };
      const picker = await choose();
      expect(picker.chrome?.testID).toBe('saved-secret-picker-sheet');
      const selection = { ref: formatSharedSavedSecretRefV1('registry-secret'), resourceRevision: 7 };
      if (!selects) {
        await act(async () => picker.onRequestClose());
        expect(writes).toEqual([]);
        expect(deploy).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId(row)).not.toBeNull();
        return;
      }
      await act(async () => picker.props.referenceSelection.onSelect(selection));
      await settle(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({ environmentId: environment.id, expectedRevision: 3, remove: [] });
      expect((writes[0] as { set: unknown[] }).set).toEqual([
        { purpose: 'registry', access: 'pull', targetLinkId: 'saved-runtime-link', registryOrigin: 'https://ghcr.io',
          source: { kind: 'secret', ...selection } },
      ]);
      if (scenario === 'failed binding write') {
        await settle(() => expect(screen.findAllByType(SurfaceStateCard)
          .find(node => node.props.testID === `${row}.failed`)?.props).toMatchObject({
          diagnosticCode: 'secret_missing', reason: translate('deploymentRecovery.remedy.secret_missing'),
        }));
        expect(screen.findByTestId(row)).not.toBeNull();
        expect(deploy).toHaveBeenCalledTimes(1);
      } else {
        await settle(() => expect(deploy).toHaveBeenCalledTimes(2));
        expect(deploy.mock.calls.map(([input]) => input)).toEqual([
          { environmentId: environment.id, targetLinkId: 'saved-runtime-link' },
          { environmentId: environment.id, targetLinkId: 'saved-runtime-link' },
        ]);
        if (mode === 'e2ee' || scenario === 'invalid registry secret') {
          await settle(() => expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === row)
            ?.props.action?.label).toBe(translate('common.change')));
          if (scenario === 'invalid registry secret') {
            expect(screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.progress.failed')
              ?.props.title).toContain(translate('deploymentRecovery.remedy.deployment_registry_secret_invalid'));
          }
          const change = await choose();
          expect(change.props.referenceSelection.selected).toEqual(selection);
          await act(async () => change.onRequestClose());
        }
      }
      expect(created).toHaveLength(1);
    } finally { modalShow.mockRestore(); modalHide.mockRestore(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each(['created', 'outcome unknown', 'interrupted build'] as const)('preserves the draft across steps and handles %s', async result => {
    const serverId = await homes.addHome({
      name: 'Deploy',
      serverUrl: 'https://draft-steps.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'d'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const document = "services:\n  web:\n    image: nginx:stable\n    container_name: harbor\n";
    const authored: Record<string, unknown>[] = [];
    const committed: unknown[] = [];
    const saved: unknown[] = [];
    const deployed: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const hostReads: string[] = [];
    const onExit = vi.fn();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: {
          ok: true,
          sources: [],
          coverage: { complete: true, nextCursor: null },
        },
      });
      const unconfirmed = Symbol();
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'machines.setup.plan',
        tokenEpoch: 0,
        requesterInvocation: 'none',
        execute: () => {
          hostReads.push(frames[frames.length - 1]?.step ?? 'where');
          return {
            targets: [{ homeId: `srv_${'d'.repeat(32)}`, machineId: 'runtime', plan: {
              desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
              exclusions: [], support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
            } }],
            review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
          };
        },
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'deployments.environments.create',
        tokenEpoch: 0,
        failure: value => value === unconfirmed ? { errorCode: 'outcome_unknown', error: 'outcome_unknown' } : null,
        execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            authored.push(intent);
            const {
              mode: _mode,
              name: _name,
              definition: _definition,
              firstTargetLink: _link,
              ...selectors
            } = intent;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({
              kind: 'preview',
              input: {
                ...selectors,
                controllerMachineId: 'runtime',
                contentArtifactId: 'reviewed-content',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
              },
              review: {
                // As the live resolver answers a new draft: builder and controller default to the chosen Machine.
                creationDefaults: {
                  values: {
                    controllerMachineId: 'runtime',
                    buildMachineId: 'runtime',
                    retainPreviousDeployments: 1,
                  },
                  sources: {
                    controllerMachineId: 'builtin',
                    buildMachineId: 'builtin',
                    retainPreviousDeployments: 'builtin',
                  },
                },
              },
            });
          }
          committed.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
          if (result === 'outcome unknown') return unconfirmed;
          return {
            ok: true,
            environmentId: 'created-environment',
            projectSourceId: 'created-project',
            revision: 1,
            runtimeTargetLinkId: 'runtime-link',
          };
        },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({
          id: 'runtime',
          installationId: 'runtime-installation',
          activeAt: Date.now(),
        }),
      ]);
      const steps = {
        onFrame: (frame: DeploymentDraftFrame) => {
          frames.push(frame);
        },
        onExit,
      };
      // Create runs through the Home harness end to end. Deploy is a finite controller Action whose Machine custody the
      // harness does not model, so its transport is recorded at the Action seam (`deployments.deploy`'s input and result).
      const actions = { ...createDeploymentActions(account.accountLifetime),
        deploy: async (input: Parameters<ReturnType<typeof createDeploymentActions>['deploy']>[0]) => {
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        } };
      const buildArtifactId = 'build-receipt';
      const { content: buildReceiptContent } = createDeploymentReceiptDetailV1();
      let buildReceipt = createDeploymentReceiptHeaderV1({ id: 'first-deploy', environmentId: 'created-environment', targetLinkId: 'runtime-link',
        state: 'running', settledAtMs: undefined, contentArtifactId: buildArtifactId });
      if (result === 'interrupted build') {
        const environment = createDeploymentEnvironmentHeaderV1({
          id: 'created-environment', serverId: `srv_${'d'.repeat(32)}`, projectSourceId: 'created-project',
          controllerMachineId: 'runtime', runtimeTargetLinkId: undefined,
        });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
          header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' },
          body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content) });
        homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', {
          body: { ok: true, environment, targetLinks: [] },
        });
        await account.createArtifactDocument({ artifactId: buildArtifactId,
          header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Build images' },
          body: JSON.stringify(buildReceiptContent) });
        homes.answer(serverId, 'GET /v1/deployments/environments/created-environment/deployments', {
          select: () => ({ body: { ok: true, items: [buildReceipt], nextCursor: null } }),
        });
        homes.answer(serverId, 'GET /v1/deployments/receipts/first-deploy', {
          select: () => ({ body: { ok: true, deployment: buildReceipt } }),
        });
      }
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({
          lifetime: account.accountLifetime,
          initiallyNew: true,
        });
        return (
          <DeploymentEnvironmentDraft
            lifetime={account.accountLifetime}
            sourceId={null}
            projectChoice={projectChoice}
            definitionKind="compose"
            initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
            phone={false}
            actions={actions}
            steps={steps}
            onApprovalRequested={() => {}}
            onSaved={(id, next) => saved.push([id, next])}
            onDiscard={() => {}}
          />
        );
      }
      // The modal host's presentation owner: a retained dialog is suspended while another destination is current.
      let setSuspended!: (suspended: boolean) => void;
      function PresentedDraft() {
        const [suspended, set] = React.useState(false);
        setSuspended = set;
        return <ModalRoutePresentationContext.Provider value={{ suspended, willNavigate: () => {} }}>
          <SteppedDraft />
        </ModalRoutePresentationContext.Provider>;
      }
      const screen = await renderScreen(<PresentedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const field = (id: string) =>
        screen
          .findAllByType(FieldTextInput)
          .find((node) => node.props.testID === id);
      const settle = (check: () => void) =>
        waitForHomeGovernance(async () => {
          await act(async () => {});
          check();
        });

      // The host frames the steps: no page header of the draft's own, and nothing of Configure on Where.
      expect(screen.findAllByType(PageHeader)).toHaveLength(0);
      await settle(() => expect(frame().step).toBe('where'));
      expect(
        field('project-deployments.draft.composeDocument'),
      ).toBeUndefined();
      // The Machine that answers is chosen for the person; Where can continue without a name typed.
      await settle(() => expect(frame().primary.disabled).toBe(false));
      expect(frame().runsOn).toMatchObject({ kind: 'machine' });

      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await settle(() => expect(hostReads).toEqual(['configure']));
      await act(async () =>
        field('project-deployments.draft.project.newName')!.props.onChangeText(
          'Operations',
        ),
      );
      await act(async () =>
        field('project-deployments.draft.composeDocument')!.props.onChangeText(
          document,
        ),
      );
      // Under deploy-flow-final-1203 (f-d1–f-d14), Setup renders the Release on connector and Environment name directly
      // without a collapsed More settings drawer; renaming Production → Staging with its switch untouched clears production.
      expect(screen.findByTestId('project-deployments.draft.releaseRule')).not.toBeNull();
      if (result !== 'outcome unknown') {
        await act(async () => field('project-deployments.draft.nameField')!.props.onChangeText('Staging'));
      }

      // Back to Where and forward again: the same instance, so the document is still there.
      await act(async () => frame().back());
      await settle(() => expect(frame().step).toBe('where'));
      await act(async () => frame().press());
      await settle(() =>
        expect(
          field('project-deployments.draft.composeDocument')?.props.value,
        ).toBe(document),
      );

      // Setup's one named press creates and deploys (lab deploy-target-step-1129 dt8): no Review step in between.
      await settle(() => expect(frame().primary.disabled).toBe(false));
      const { t } = await import('@/text');
      expect(frame().primary.title).toBe(t('newApp.deploy.deploy'));
      expect(committed).toEqual([]);
      await act(async () => frame().press());
      if (result === 'outcome unknown') {
        await settle(() => expect(screen.findByTestId('project-deployments.draft.outcome-unknown')).not.toBeNull());
        expect(screen.findAllByType(AttentionBanner).find(node => node.props.testID === 'project-deployments.draft.outcome-unknown')?.props.details)
          .toContain('outcome_unknown');
        expect(frame().step).toBe('configure');
        expect(deployed).toEqual([]);
        await act(async () => frame().back());
        expect(onExit).toHaveBeenCalledOnce();
        // Never kept for the same source: it would come back with the unconfirmed Create.
        expect(onExit).toHaveBeenCalledWith(false);
        expect(saved).toEqual([]);
        // R20-D8: the dialog steps aside for another destination, then its entry opens it again. The writing stays;
        // the unconfirmed Create does not, so the person presses again instead of facing a stale result.
        await act(async () => setSuspended(true));
        await act(async () => setSuspended(false));
        await settle(() => expect(screen.findByTestId('project-deployments.draft.outcome-unknown')).toBeNull());
        expect(frame().step).toBe('configure');
        expect(field('project-deployments.draft.composeDocument')?.props.value).toBe(document);
        await settle(() => expect(frame().primary.disabled).toBe(false));
        await act(async () => frame().press());
        await settle(() => expect(committed).toHaveLength(2));
        expect(authored).toHaveLength(2);
        expect(authored[0]).toMatchObject({ protection: 'production' });
        await screen.unmount();
        return;
      }
      // The same press deployed the Environment it created, on the target link Create returned, through Deploy.
      await settle(() => expect(deployed).toHaveLength(1));
      expect(authored).toHaveLength(1);
      expect(authored[0]).toMatchObject({
        newProject: { name: 'Operations' },
        definition: { from: 'compose' },
        name: 'Staging',
        protection: 'nonProduction',
      });
      expect(committed).toHaveLength(1);
      expect(deployed).toEqual([expect.objectContaining({ environmentId: 'created-environment', targetLinkId: 'runtime-link' })]);
      // Then the dialog hands off in place to the Environment's own deploy card; it never jumps to the page.
      await settle(() => expect(frame().step).toBe('deploying'));
      const { DeploymentFirstDeployCard } = await import('./DeploymentFirstDeployCard');
      expect(screen.findAllByType(DeploymentFirstDeployCard).map(node => node.props.environmentId)).toEqual(['created-environment']);
      expect(frame().handoff?.phase).toBe('deploying');
      // The card's run heading is the sheet's head, so the card draws none of its own (UI-FIDELITY-R4 R4-3).
      await settle(() => expect(frame().runHead?.title).toBeTruthy());
      expect(screen.findByTestId('project-deployments.environment.run.title')).toBeNull();
      expect(saved).toEqual([]);
      // While it deploys the sheet offers Close and Cancel deploy; the Environment page comes with the result (R6-LIVE N1).
      expect(frame().primary.title).toBe(translate('common.close'));
      expect(frame().secondary).toMatchObject({ testID: 'newApp.deploy.live.cancel',
        title: translate('projects.deployments.receipt.cancelAnyway') });

      if (result === 'interrupted build') {
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => {
          const updated = await account.updateArtifactDocument({
            artifactId: buildArtifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Build images' },
            body: JSON.stringify({ ...buildReceiptContent, steps: [{ id: 'build', label: 'Build images', state: 'failed' }],
              failure: { code: 'machine_unavailable', phase: 'build', effectAttempted: false,
                failureCause: { phase: 'deployment.controller', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, httpStatus: null } } }),
          });
          if (!updated.ok) throw new Error(updated.errorCode);
          buildReceipt = createDeploymentReceiptHeaderV1({ ...buildReceipt, state: 'failed', revision: 2,
            settledAtMs: 2000, contentHeaderVersion: updated.revision.headerVersion, contentBodyVersion: updated.revision.bodyVersion });
          publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
            projectSourceId: 'created-project', environmentId: buildReceipt.environmentId, deploymentId: buildReceipt.id, revision: buildReceipt.revision,
          }).entityId], { changeKinds: ['account'] });
        });
        await settle(() => expect(frame().handoff?.phase, JSON.stringify(homes.requests.map(({ method, path }) => [method, path])
          .filter(([, path]) => path?.includes('/deployments/') || path?.includes('/artifacts')))).toBe('failed'));
        await settle(() => expect(frame().primary.title).toBe(translate('projects.deployments.deployAgain')));
        expect(frame().runHead?.lead).toContain(translate('projects.deployments.nothingChanged'));
        await act(async () => frame().press());
        await settle(() => expect(deployed).toHaveLength(2));
        expect(deployed[1]).toEqual(expect.objectContaining({ environmentId: 'created-environment', targetLinkId: 'runtime-link' }));
        expect(committed).toHaveLength(1);
        await screen.unmount();
        return;
      }

      // Once it is live, the card's Add an address opens the Environment on its Domains add form.
      await act(async () => screen.findByType(DeploymentFirstDeployCard).props.onAddAddress());
      expect(saved).toEqual([['created-environment', { projectSourceId: 'created-project', tab: 'domains' }]]);
      const { inlineAddDraftKey, INLINE_ADD_OPEN, useInlineAddDraftField } = await import('./inlineAddDraft');
      const { renderHook } = await import('@/dev/testkit');
      const form = await renderHook(() => useInlineAddDraftField(
        inlineAddDraftKey(account.accountLifetime.scope, 'created-environment', 'domains'), INLINE_ADD_OPEN, false)[0]);
      expect(form.getCurrent()).toBe(true);

      // Back from Where leaves the draft for the host's previous step.
      expect(onExit).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it.each([
    { label: 'no domains', domains: [] },
    { label: 'first administrator', domains: [], firstRun: true },
    { label: 'required domain', domains: [{ key: 'web', service: 'app', containerPort: 20128, protocol: 'http', required: true }] },
    { label: 'Machine review', domains: [], machineReview: true },
    { label: 'Umami with required variables', domains: [], umami: true },
  ] as const)('a catalog app carries its exact pin and required choices through Setup’s one press ($label)', async (testCase) => {
    const umami = 'umami' in testCase ? await readUmamiTemplate() : null;
    const domains = umami?.template.domains ?? testCase.domains;
    const expectsFirstRun = 'firstRun' in testCase;
    const title = umami ? 'Umami' : expectsFirstRun ? 'First-run monitor' : 'Plausible';
    const serverId = await homes.addHome({ name: 'Deploy catalog', serverUrl: 'https://draft-steps-catalog.test', accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const authored: Record<string, unknown>[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const machineReview = 'machineReview' in testCase;
    const reviewDigest = 'R'.repeat(43);
    const { readHappierAppCatalogItemV1 } = await import('@happier-dev/protocol/registries/formats/happierAppCatalog');
    const { readStoreAppTemplate } = await import('@/components/store/presets/storePresetDoor');
    const { t } = await import('@/text');
    const catalogEntry = readStoreAppTemplate(readHappierAppCatalogItemV1({
      sourceId: 'apps', fetchedAt: 1, itemId: 'plausible',
      catalog: { schemaVersion: 1, apps: [{ itemId: 'plausible', app: { ...catalogTemplate(title, [...domains]),
        ...(expectsFirstRun ? { firstRunSetup: true } : {}) } }] },
    }));
    if (!catalogEntry) throw new Error('Expected the exact ready Store app');
    const templateRef = umami?.templateRef ?? catalogEntry.templateRef;
    const catalogApp = { templateRef, title, template: umami?.template ?? catalogEntry.app };
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input, context) => {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          authored.push(intent);
          if (umami && authored.length === 1) return { refusedVariable: 'POSTGRES_DB' };
          if (machineReview && intent.mode !== 'preview' && context.invocation.presentUserConfirmation?.reviewDigest !== reviewDigest) {
            return { reviewInput: intent };
          }
          if (intent.mode !== 'preview') return { ok: true, environmentId: 'created-catalog-app', revision: 1, projectSourceId: 'created-project', runtimeTargetLinkId: 'runtime-link' };
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...intent, mode: 'apply', controllerMachineId: 'runtime' },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        },
        failure: result => {
          if (typeof result !== 'object' || result === null) return null;
          if ('refusedVariable' in result) return { errorCode: 'template_variable_required', error: 'template_variable_required', details: { key: result.refusedVariable } };
          if ('reviewInput' in result) return { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
            details: { review: { actionArgs: result.reviewInput, preview: { summary: 'Check the catalog placement' } }, reviewDigest } };
          return null;
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      const deployed: unknown[] = [];
      const actions = { ...createDeploymentActions(account.accountLifetime),
        deploy: async (input: Parameters<ReturnType<typeof createDeploymentActions>['deploy']>[0]) => {
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        } };
      function CatalogDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true, initialNewProjectName: title });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          catalogApp={catalogApp} phone={false} actions={actions}
          steps={steps} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const databaseField = 'project-deployments.draft.catalogChoices.variable.POSTGRES_DB';
      const screen = await renderScreen(<CatalogDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      expect(authored).toEqual([]);
      expect(deployed).toEqual([]);
      expect(Boolean(screen.findByTestId('project-deployments.draft.firstRunWarning')),
        'catalog Setup discloses first-admin setup before Create').toBe(expectsFirstRun);
      // Under deploy-flow-final-1203, a catalog app with domains renders them above the Release on connector;
      // one with no domains omits the empty code section so the Release on connector opens flush at the top.
      expect(screen.findByTestId('project-deployments.draft.catalogApp')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.releaseRule')).not.toBeNull();
      const domainTestId = `project-deployments.draft.domain.${domains[0]?.key ?? 'web'}`;
      if (domains.length) {
        expect(screen.findByTestId('project-deployments.draft.map.code')).not.toBeNull();
        expect(screen.findByTestId(domainTestId)).not.toBeNull();
        // Umami never reads its own address, so nothing waits for one.
        if (!umami) {
          expect(frame().primary.disabled).toBe(true);
          expect(frame().waitingFor).toBe(t('capabilities.store.appPage.domainRequired'));
          await act(async () => frame().press());
          expect(authored).toHaveLength(0);
        }
        await act(async () => screen.changeTextByTestId(domainTestId, 'app.example.test'));
      } else {
        expect(screen.findByTestId('project-deployments.draft.map.code')).toBeNull();
        expect(screen.findByTestId(domainTestId)).toBeNull();
      }
      if (umami) {
        expect(frame().primary.disabled).toBe(true);
        expect(frame().waitingFor).toBe(t('session.actionsDraft.validation.requiredField', { field: 'POSTGRES_DB' }));
        await act(async () => frame().press());
        expect(authored).toHaveLength(0);
        await act(async () => screen.changeTextByTestId(databaseField, '   '));
        expect(frame().primary.disabled).toBe(true);
        await act(async () => screen.changeTextByTestId(databaseField, 'analytics'));
        await settle(() => expect(frame().primary.disabled).toBe(false));
        focusedInput.mockClear();
        await act(async () => frame().press());
        await settle(() => expect(focusedInput).toHaveBeenCalledWith(databaseField));
        expect(frame().step).toBe('configure');
        expect(field(screen, databaseField).props.error).toContain('POSTGRES_DB');
        expect(field(screen, databaseField).props.value).toBe('analytics');
        await act(async () => screen.changeTextByTestId(databaseField, 'analytics-db'));
      }
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      if (machineReview) {
        await settle(() => {
          expect(authored).toHaveLength(1);
          expect(frame().step).toBe('configure');
          expect(frame().primary.disabled).toBe(false);
        });
        await act(async () => frame().press());
      }
      await settle(() => expect(frame().step).toBe('deploying'));
      expect(deployed).toHaveLength(1);
      // The receiving Action prepares the exact pin and choices. Setup does not request another preview.
      expect(authored.map(intent => intent.mode === 'preview' ? 'preview' : 'create')).toEqual(umami || machineReview ? ['create', 'create'] : ['create']);
      const intent = authored.at(-1);
      expect(intent).toMatchObject({ newProject: { name: title }, definition: { from: 'catalogApp', templateRef },
        firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
      expect(intent?.domainBindings).toEqual(domains.length ? [{ templateDomainId: domains[0]?.key, hostname: 'app.example.test' }] : undefined);
      expect(intent?.bindings).toEqual(umami ? [{ purpose: 'variable', phase: 'runtime', name: 'POSTGRES_DB',
        source: { kind: 'value', value: 'analytics-db' } }] : undefined);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each(['invalid_parameters', MACHINE_OWNER_SHARE_REQUIRED])('a Create refused with %s says why and leaves nothing created', async refusalCode => {
    const serverId = await homes.addHome({ name: 'Deploy refused', serverUrl: 'https://draft-steps-refused.test', accountId: 'alice',
      serverIdentityId: `srv_${'9'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const templateRef = { sourceId: 'apps', itemId: 'plausible', version: '2.1.0', ref: { kind: 'content' as const, digest: `sha256:${'b'.repeat(64)}` } };
    let createAttempts = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          if (typeof input !== 'object' || input === null || !('mode' in input) || input.mode !== 'preview') {
            createAttempts++;
            return { refused: true };
          }
          const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
            DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors,
            controllerMachineId: 'runtime', contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        },
        failure: result => typeof result === 'object' && result !== null && 'refused' in result
          ? { errorCode: refusalCode, error: refusalCode, effectAttempted: false } : null });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function CatalogDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true, initialNewProjectName: 'Plausible' });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          catalogApp={{ templateRef, title: 'Plausible', template: catalogTemplate('Plausible', []) }} phone={false} actions={createDeploymentActions(account.accountLifetime)}
          steps={steps} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<CatalogDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().primary.disabled).toBe(false));
      // Setup's one press: Create refuses, and Setup says so in place; nothing was created, so the dialog says that too.
      await act(async () => frame().press());
      await settle(() => expect(screen.findByTestId('project-deployments.draft.refused')).not.toBeNull());
      expect(frame().step).toBe('configure');
      expect(frame().refused, 'the dialog says nothing was created').toBe(true);
      expect(frame().created).toBe(false);
      expect(createAttempts).toBe(1);
      // The stop is the shared state line every Setup stop uses (R4 N5), and it never points at a review the wizard
      // does not have: its remedy names the choices on Setup itself.
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const line = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.refused');
      expect(line?.props.size).toBe('line');
      if (refusalCode === MACHINE_OWNER_SHARE_REQUIRED) {
        expect(line?.props.reason).toBe(translate('errors.machineOwnerShareRequired', { owner: null }));
      }
      const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
      expect(readDeploymentRefusalRecoveryV1('invalid_parameters')?.nextAction.destination).not.toBe('review');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('opens the saved Environment instead of entering deploying when Create omits runtimeTargetLinkId', async () => {
    const serverId = await homes.addHome({ name: 'Deploy no runtime link', serverUrl: 'https://draft-steps-no-link.test', accountId: 'alice',
      serverIdentityId: `srv_${'8'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const saved: unknown[] = [];
    const deployed: unknown[] = [];
    const templateRef = { sourceId: 'apps', itemId: 'plausible', version: '2.1.0', ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } };
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          if (intent.mode !== 'preview') return { ok: true, environmentId: 'created-no-link', revision: 1, projectSourceId: 'created-project' };
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...intent, mode: 'apply', controllerMachineId: 'runtime' },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      const actions = { ...createDeploymentActions(account.accountLifetime),
        deploy: async (input: Parameters<ReturnType<typeof createDeploymentActions>['deploy']>[0]) => {
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'unexpected-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        } };
      function CatalogDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true, initialNewProjectName: 'Plausible' });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          catalogApp={{ templateRef, title: 'Plausible', template: catalogTemplate('Plausible', []) }} phone={false} actions={actions}
          steps={steps} onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<CatalogDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(saved).toEqual([['created-no-link', { projectSourceId: 'created-project' }]]));
      expect(deployed).toHaveLength(0);
      expect(frames.some(entry => entry.step === 'deploying')).toBe(false);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('shows Team-sharing remedy and keeps Setup retryable on source_machine_access_missing refusal', async () => {
    const serverId = await homes.addHome({ name: 'Deploy team machine refused', serverUrl: 'https://draft-steps-team-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'7'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const templateRef = { sourceId: 'apps', itemId: 'plausible', version: '2.1.0', ref: { kind: 'content' as const, digest: `sha256:${'d'.repeat(64)}` } };
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          if (intent.mode !== 'preview') {
            return { ok: false, error: 'machine_unavailable', role: 'controller', machineIds: ['runtime'],
              nextActions: ['chooseAnother'], effectAttempted: false,
              diagnostic: { reason: 'source_machine_access_missing', requiredFact: 'source_machine_use', remedy: 'share_machine_with_source_owner' } };
          }
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...intent, mode: 'apply', controllerMachineId: 'runtime' },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function CatalogDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true, initialNewProjectName: 'Plausible' });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          catalogApp={{ templateRef, title: 'Plausible', template: catalogTemplate('Plausible', []) }} phone={false}
          actions={createDeploymentActions(account.accountLifetime)} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<CatalogDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(screen.findByTestId('project-deployments.draft.refused')).not.toBeNull());
      const line = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.refused');
      expect(String(line?.props.reason ?? '')).toMatch(/share the machine with the team/i);
      expect(String(line?.props.reason ?? '')).not.toContain('Reconnect it or choose another machine');
      expect(frame().step).toBe('configure');
      expect(frame().created).toBe(false);
      expect(frame().handedOff).toBe(false);
      expect(frame().primary.disabled).toBe(false);
      expect(screen.findAllByType(SessionMachineField).length).toBeGreaterThan(0);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('Where shows the places as one grid of cards; Setup holds the Machine picker and waits while that Machine is away (dt12)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy where', serverUrl: 'https://draft-steps-where.test', accountId: 'alice',
      serverIdentityId: `srv_${'9'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'away', installationId: 'away-installation', activeAt: Date.now() - 7 * 24 * 3600_000 }),
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        definitionKind="compose" phone={false} actions={createDeploymentActions(account.accountLifetime)} steps={steps}
        initialMachineId="away" onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
      const { t } = await import('@/text');
      const choices = () => screen.findAllByType(HappierRadioChoiceList).find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames.length).toBeGreaterThan(0); });
      // Under deploy-flow-final-1203 (f-c1), Where uses target-only choice rows with the Machine picker in place,
      // the canonical connect-a-server path, and a quiet More platforms link beneath the list.
      expect(choices()?.props.presentation).toBe('rows');
      expect(choices()?.props.options.map((option: { id: string }) => option.id)).toEqual(['own-server', 'connect-server']);
      expect(screen.findByTestId('project-deployments.draft.morePlatforms')).not.toBeNull();
      // The Machine is Setup's choice now: Where continues, and Setup waits for an answering Machine.
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames[frames.length - 1]!.primary.disabled).toBe(false); });
      await act(async () => frames[frames.length - 1]!.press());
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames[frames.length - 1]!.step).toBe('configure'); });
      expect(screen.findByTestId('project-deployments.draft.machineAwayNotice')).not.toBeNull();
      expect(frames[frames.length - 1]!.primary.disabled).toBe(true);
      // A disabled primary says what it waits for, for the host's footer (DESIGN-ACCEPT-2 W7).
      expect(frames[frames.length - 1]!.waitingFor).toBeTruthy();
      const machineField = screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      await act(async () => machineField.props.onSelectMachine({ id: 'runtime' }));
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('project-deployments.draft.machineAwayNotice')).toBeNull(); });
      expect(frames[frames.length - 1]!.waitingFor).not.toBe(t('newApp.deploy.waitMachine'));
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('stepped Where says why it recommends a place, on that place: a stored Compose file runs on your Machine as written (P60 R3)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy why', serverUrl: 'https://draft-steps-why.test', accountId: 'alice',
      serverIdentityId: `srv_${'8'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const steps = { onFrame: () => {}, onExit: () => {} };
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        definitionKind="compose" phone={false} actions={createDeploymentActions(account.accountLifetime)} steps={steps}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
      const { t } = await import('@/text');
      const choices = () => screen.findAllByType(HappierRadioChoiceList).find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(choices()).toBeDefined(); });
      const ownServer = choices()!.props.options.find((option: { id: string }) => option.id === 'own-server');
      expect(ownServer?.description).toContain(t('projects.deployments.recommendation.stored'));
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('offers Your own server (connect-server) in stepped Where, opens presentMachineAddSheet (purpose machine, no Create one), and advances to Setup on arrival', async () => {
    const serverId = await homes.addHome({ name: 'Deploy connect step', serverUrl: 'https://draft-steps-connect-server.test', accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show').mockReturnValue('machine-add-sheet-id');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, []);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        definitionKind="compose" phone={false} actions={createDeploymentActions(account.accountLifetime)} steps={steps}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
      const choices = () => screen.findAllByType(HappierRadioChoiceList).find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames.length).toBeGreaterThan(0); });
      expect(choices()?.props.options.map((option: { id: string }) => option.id)).toContain('connect-server');
      // With no Machine on this Home, the way to connect a server is the choice Where starts on, and Continue works.
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(choices()?.props.value).toBe('connect-server');
        expect(frames[frames.length - 1]!.primary.disabled).toBe(false); });
      await act(async () => frames[frames.length - 1]!.press());
      expect(modalShow).toHaveBeenCalledTimes(1);
      const modalConfig = modalShow.mock.calls[0]![0] as { chrome?: { testID?: string }; props?: { purpose?: string; serverId?: string; initialPath?: string; onCreate?: unknown; onUseMachine?: (m: { serverId: string; machineId: string }) => void } };
      expect(modalConfig.chrome?.testID).toBe('machine-add-sheet');
      expect(modalConfig.props?.purpose).toBe('machine');
      expect(modalConfig.props?.initialPath).toBe('ssh');
      expect(modalConfig.props?.serverId).toBe(account.accountLifetime.scope.serverId);
      expect(modalConfig.props?.onCreate).toBeUndefined();
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'connected-vps', installationId: 'connected-vps-installation', activeAt: Date.now() }),
      ]));
      await act(async () => modalConfig.props?.onUseMachine?.({ serverId, machineId: 'connected-vps' }));
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames[frames.length - 1]!.step).toBe('configure'); });
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('connected-vps');
      await screen.unmount();
    } finally {
      modalShow.mockRestore();
      standardCleanup(); account.dispose(); storage.setState(previous);
    }
  });

  it('Configure says what its Review waits for, first empty field first: the image, its port, then the new Project’s name (DESIGN-ACCEPT-3)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy configure', serverUrl: 'https://draft-steps-configure.test', accountId: 'alice',
      serverIdentityId: `srv_${'7'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function ImageDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind="image" phone={false} actions={createDeploymentActions(account.accountLifetime)} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<ImageDraft />);
      const frame = () => frames[frames.length - 1]!;
      const field = (id: string) => screen.findAllByType(FieldTextInput).find((node) => node.props.testID === id);
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      const { t } = await import('@/text');
      expect(frame().primary.disabled).toBe(true);
      expect(frame().waitingFor).toBe(t('newApp.deploy.configureNeeds.image'));
      await act(async () => field('project-deployments.draft.imageName')!.props.onChangeText('nginx:1.27-alpine'));
      await settle(() => expect(frame().waitingFor).toBe(t('newApp.deploy.configureNeeds.port')));
      await act(async () => field('project-deployments.draft.imagePort')!.props.onChangeText('80'));
      await settle(() => expect(frame().waitingFor).toBe(t('newApp.deploy.configureNeeds.project')));
      await act(async () => field('project-deployments.draft.project.newName')!.props.onChangeText('Studio invoices'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      expect(frame().waitingFor ?? null).toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('one notice per cause: a target refusal for a Machine that is not answering is said once, by that Machine (journey-deploy revFail)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy notice', serverUrl: 'https://draft-steps-notice.test', accountId: 'alice',
      serverIdentityId: `srv_${'8'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let attempts = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository: {
          provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https' },
        defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'away', installationId: 'away-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: () => { attempts++; return null; },
        failure: () => ({ errorCode: 'target_unavailable', error: 'target_unavailable' }) });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'away', installationId: 'away-installation', active: false }),
        createMachineFixture({ id: 'here', installationId: 'here-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      // The person picks the away Machine on purpose; the draft still lets them try.
      await act(async () => machine().props.onSelectMachine({ id: 'away' }));
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Shop'));
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(header().props.primaryAction.disabled).toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(attempts).toBe(1);
        expect(screen.findByTestId('project-deployments.draft.machineAwayNotice')).not.toBeNull(); });
      // Exactly one notice says it, as the shared line at the Machine it concerns: no banner, no "Couldn't save" card.
      expect(screen.findAllByType(AttentionBanner).map(node => node.props.testID)).toEqual([]);
      const notice = screen.findAllByType(SurfaceStateCard).filter(node => node.props.testID === 'project-deployments.draft.machineAwayNotice');
      expect(notice.map(node => node.props.size)).toEqual(['line']);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('a suggested own-server target lands on the Machine card and can continue (AUTO-U1 03:58Z)', async () => {
    const { OWN_SERVER_DEPLOYMENT_TARGET_V1 } = await import('@happier-dev/deployments');
    const serverId = await homes.addHome({ name: 'Deploy suggested', serverUrl: 'https://draft-steps-suggested.test', accountId: 'alice',
      serverIdentityId: `srv_${'7'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        definitionKind="compose" phone={false} actions={createDeploymentActions(account.accountLifetime)} steps={steps}
        initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
      const choices = () => screen.findAllByType(HappierRadioChoiceList).find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames[frames.length - 1]?.primary.disabled).toBe(false); });
      expect(choices()?.props.value).toBe(OWN_SERVER_DEPLOYMENT_TARGET_V1.id);
      expect(frames[frames.length - 1]!.runsOn).toMatchObject({ kind: 'machine' });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([
    { label: 'carries facts of its own', preview: { kind: 'deployment-cost', facts: ['Provider billing may apply'] } },
    { label: 'carries no facts', preview: undefined },
  ])('the controller confirmation that $label: the Setup press answers it (lab dt8, no Confirm step)', async ({ preview }) => {
    const serverId = await homes.addHome({ name: 'Deploy confirm', serverUrl: `https://draft-steps-confirm-${preview ? 'facts' : 'plain'}.test`,
      accountId: 'alice', serverIdentityId: `srv_${(preview ? 'c' : 'e').repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const committed: unknown[] = [];
    const deployed: unknown[] = [];
    const asked: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          committed.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      // The receiving executor's confirmation for Create, carried back to the step (its preview is the controller's own
      // facts, such as cost); the Home harness runs everything else, and Deploy is recorded at the Action seam.
      const actions = { ...real,
        prepareCreate: async (...[input, operation, confirmation]: Parameters<typeof real.prepareCreate>) => {
          asked.push(preview ?? null);
          const confirmed = await confirmation!({ actionId: 'deployments.environments.create', input, preview,
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) throw Object.assign(new Error('approval_rejected'), { code: 'approval_rejected' });
          return real.prepareCreate(input, operation);
        },
        deploy: async (input: Parameters<typeof real.deploy>[0]) => { deployed.push(input); return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const }; },
      };
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<SteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
      await act(async () => { void frame().press(); });
      if (preview) {
        // The controller's own facts open under the result on Setup; the press has not counted yet.
        await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
        expect(frame().step).toBe('configure');
        expect(frame().primary.disabled).toBe(false);
        expect(committed).toEqual([]);
        expect(deployed).toEqual([]);
        // Back declines them: nothing is created, and Setup stays as it was.
        await act(async () => frame().back());
        await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0));
        expect(frame().step).toBe('configure');
        expect(committed).toEqual([]);
        // The next press asks again; pressing once more answers the facts it shows, and then it creates and deploys.
        await act(async () => { void frame().press(); });
        await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(1));
        await act(async () => frame().press());
      }
      await settle(() => expect(deployed).toHaveLength(1));
      expect(committed).toHaveLength(1);
      expect(asked).toHaveLength(preview ? 2 : 1);
      expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('the deploy’s carried review opens on Setup as its one review, in the person’s words; the press answers it and no dialog stacks (R5 E1)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy review', serverUrl: 'https://draft-steps-deploy-review.test',
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const deployed: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      // The controller carries Deploy's review back to the press that asked for it (its steps and technical details).
      const actions = { ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { kind: 'deployment-steps', facts: ['Upload the reviewed compiled Worker'] },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        },
      } as typeof real;
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<SteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
      const shownBefore = modalShow.mock.calls.length;
      await act(async () => { void frame().press(); });
      // Deploy's review asks on Setup in one line naming what is new; its facts wait behind Details, and the footer
      // carries the same line where a phone's press is (R7 #2). Its primary is the deploy itself; beside it only Discard,
      // for the Environment the press already saved (UI-FIDELITY-R3 R3-6 ruling).
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
      expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0);
      expect(frame()).toMatchObject({ step: 'configure', handedOff: false, status: translate('newApp.deploy.askOther'),
        secondary: { testID: 'project-deployments.draft.deployAsk.discard' },
        primary: { title: translate('newApp.deploy.deployWithTheseAction'), disabled: false, loading: false } });
      await screen.pressByTestIdAsync('project-deployments.draft.deployAsk.details');
      await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts).map(node => node.props.actionId))
        .toEqual(['deployments.deploy']));
      expect(deployed).toEqual([]);
      await act(async () => frame().press());
      await settle(() => expect(deployed).toHaveLength(1));
      await settle(() => expect(frame().step).toBe('deploying'));
      // One review: nothing opened a dialog over the wizard for it.
      expect(modalShow.mock.calls.length).toBe(shownBefore);
      await screen.unmount();
    } finally { modalShow.mockRestore(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each(['machineReview', 'several'] as const)('the inline ask names every new fact and opens a Machine review by default (SEC-BATCH-7 L1/L2: %s)', async variant => {
    const serverId = await homes.addHome({ name: 'Deploy review', serverUrl: `https://draft-steps-deploy-facts-${variant}.test`,
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const deployed: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      // The controller carries Deploy's review back to the press that asked for it (its steps and technical details).
      const actions = { ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: variant === 'machineReview' ? { actionId: 'deployments.deploy', actionArgs: input,
              deploymentReview: DeploymentApprovalReviewV1Schema.parse({ inspection: 'complete',
                environment: { id: 'created-environment', name: 'Production' },
                revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` }, machineId: 'runtime',
                services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped',
                  healthcheck: 'configured', ports: [], mounts: [] }],
                risks: [{ kind: 'privileged', service: 'web' }],
                buildStrategy: { kind: 'railpack', overrides: {}, bindingPhases: [], unavailable: 'railpack_setup_required' },
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } }) }
              : { actionId: 'deployments.deploy', actionArgs: input, teamCredentialSources: [{ teamId: 'team' }],
                hostReviewedChildren: { children: [{ action: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
                  role: 'deploy.source', input: { machineId: 'elsewhere', projectSourceId: 'created-project' } }] } },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        },
      } as typeof real;
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<SteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
      const shownBefore = modalShow.mock.calls.length;
      await act(async () => { void frame().press(); });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
      if (variant === 'machineReview') {
        // What the press answers (risks, then the services that start) stands as the ask's items without a press on
        // Technical details (f-d12). It is said once: no banner, no footer repeat, and it says the Environment is already
        // saved, so nothing claims the press has not changed anything (UI-FIDELITY-R3 R3-5, R3-6).
        // Every item has one anatomy (UI-FIDELITY-R5 D2): what it is about and does, then the consequence or remedy.
        const { HappierDecisionBlock, joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
        const ask = screen.findAllByType(HappierDecisionBlock).find(node => node.props.testID === 'project-deployments.draft.deployAsk')!;
        expect(ask.props.items.map((item: { title: string; detail?: string; tone?: string }) => [item.title, item.detail ?? null, item.tone ?? null]))
          .toEqual([
            // A builder without Railpack can't build this at all, so that leads.
            [translate('projects.deployments.preparation.railpack.setupNeeded'), null, 'warning'],
            [joinHappierFacts('web', translate('projects.deployments.review.risk.privileged')), translate('newApp.deploy.askRemedy.privileged'), 'warning'],
            ['web', null, null],
          ]);
        expect(screen.findByTestId('project-deployments.draft.deployAsk.railpackSetup')).not.toBeNull();
        // The press answers the question it stands under, and the saved line names that same button (UI-FIDELITY-R5 D7).
        const press = translate('newApp.deploy.deployWithTheseAction');
        expect(frame().primary.title).toBe(press);
        expect(ask.props.footnote).toBe(translate('newApp.deploy.askSaved', { name: 'Production', action: press }));
        expect(frame().status).toBeNull();
        expect(screen.findByTestId('project-deployments.draft.deployAsk.summary')).toBeNull();
        expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0);
        await screen.pressByTestIdAsync('project-deployments.draft.deployAsk.details');
        await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts).map(node => node.props.actionId))
          .toEqual(['deployments.deploy']));
      } else {
        // Each fact by name, never the generic line.
        const status = frame().status ?? '';
        expect(status.startsWith(translate('newApp.deploy.askTeamCredential'))).toBe(true);
        expect(status).toContain(translate('newApp.deploy.askOtherMachine', { machine: translate('approvals.machineNotKnown') }));
        expect(status).not.toContain(translate('newApp.deploy.askOther'));
        expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0);
      }
      expect(deployed).toEqual([]);
      await act(async () => frame().press());
      await settle(() => expect(deployed).toHaveLength(1));
      await settle(() => expect(frame().step).toBe('deploying'));
      // One review: nothing opened a dialog over the wizard for it.
      expect(modalShow.mock.calls.length).toBe(shownBefore);
      await screen.unmount();
    } finally { modalShow.mockRestore(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('while the Machine review asks, Setup reads back what was saved and Discard <name> deletes the saved Environment (UI-FIDELITY-R3 R3-6 ruling)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy discard', serverUrl: 'https://draft-steps-deploy-discard.test',
      accountId: 'alice', serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const deployed: unknown[] = [];
    const deleted: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show');
    const modalConfirm = vi.spyOn(Modal, 'confirm');
    try {
      // A Home that offers Always-On, so Setup carries "Looked after by" beside the Machine.
      homes.answer(serverId, '/v1/account/plan', { body: alwaysOnAccountPlanFixture('proAtLimit') });
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      // Discard runs the Environment's own delete Action, as its page's Delete does; that Action reads the saved record.
      const saved = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
        id: 'created-environment', revision: 1, serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime' }) });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: {
        ok: true, environment: saved.environment, targetLinks: saved.targetLinks.map(item => item.targetLink) } });
      homes.answer(serverId, 'POST /v1/deployments/environments/created-environment/delete', { select: body => {
        deleted.push(body);
        return { body: { ok: true, environmentId: 'created-environment', revision: 2, detached: false } };
      } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      const actions = { ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { actionId: 'deployments.deploy', actionArgs: input,
              deploymentReview: DeploymentApprovalReviewV1Schema.parse({ inspection: 'complete',
                environment: { id: 'created-environment', name: 'Production' },
                revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` }, machineId: 'runtime',
                services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped',
                  healthcheck: 'configured', ports: [], mounts: [] }],
                risks: [{ kind: 'privileged', service: 'web' }],
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } }) },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          // The front door throws a declined review, as the real executor does.
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        },
      } as typeof real;
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      // The sheet's body is the scroller Deploy an app hosts the steps in (NewAppScreen's ItemList); the DOM's scrollIntoView
      // is the platform boundary that scrolls it (UI-FIDELITY-R4 R4-1).
      const { ItemList } = await import('@/components/ui/lists/ItemList');
      const revealed: string[] = [];
      const screen = await renderScreen(<ItemList testID="newApp.body"><SteppedDraft /></ItemList>, {
        createNodeMock: (element) => {
          const testID = (element.props as { testID?: unknown }).testID;
          return testID === 'project-deployments.draft.deployAsk.host' ? { scrollIntoView: () => { revealed.push(testID); } } : null;
        },
      });
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      const lookedAfterBy = () => screen.root.findAll(node => node.props.testID === 'project-deployments.draft.lookedAfterBy'
        && typeof node.props.onSelect === 'function')[0];
      await settle(() => expect(lookedAfterBy()).toBeDefined());
      expect(lookedAfterBy()!.props.disabled).not.toBe(true);
      expect(field(screen, 'project-deployments.draft.nameField').props.editable).not.toBe(false);
      await act(async () => { void frame().press(); });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
      // The ask opens where the press left the sheet; its host reveals it with the footer that answers it (the composed
      // NewAppScreen.deployAsk test proves when). What the frame hands the host scrolls the ask itself, and only while it asks.
      expect(revealed).toEqual([]);
      await act(async () => frame().revealAsk!());
      expect(revealed).toEqual(['project-deployments.draft.deployAsk.host']);
      // What it scrolls is the sheet's own body: the nearest scroller holding the ask is that list, not a second surface.
      let scroller = screen.root.findAll(node => node.props.testID === 'project-deployments.draft.deployAsk.host'
        && typeof node.type === 'string')[0]?.parent ?? null;
      while (scroller && !(scroller.props.testID === 'newApp.body' || /ScrollView/.test(String(scroller.type)))) scroller = scroller.parent;
      expect(scroller?.props.testID).toBe('newApp.body');

      // Saved and asking: Setup reads back what was saved, so nothing on it can change what is about to run. The input
      // a field draws is what takes edits: a read-only field (R4-2) stops it without a prop of the caller's own.
      const shownEditable = (id: string) => field(screen, id).findAll(node => node.props.editable !== undefined).at(-1)?.props.editable;
      for (const id of ['project-deployments.draft.nameField', 'project-deployments.draft.composeDocument',
        'project-deployments.draft.project.newName']) expect(shownEditable(id)).toBe(false);
      // "Looked after by" is part of Setup too: it reads back while the ask is open, read-only rather than disabled (R4-2).
      expect(lookedAfterBy()?.props.disabled).not.toBe(true);
      expect(lookedAfterBy()!.findAll(node => node.props.readOnly === true).length).toBeGreaterThan(0);
      // So is "Who may deploy", though the press that saved it is still in flight: shown, not dimmed, and it takes no press.
      const deployers = screen.findByTestId('project-deployments.environment.permissions.deployers:members')!;
      expect(deployers.props.accessibilityState?.disabled).toBe(false);
      expect(deployers.props.onPress).toBeUndefined();
      // Beside Back (which only declines), the ask offers to discard the Environment the press saved.
      expect(frame().secondary).toMatchObject({ title: translate('newApp.deploy.askDiscard'),
        testID: 'project-deployments.draft.deployAsk.discard' });
      await act(async () => frame().secondary!.press());
      await settle(() => expect(deleted).toHaveLength(1));
      // The Environment's own delete Action ran, without a second dialog over the sheet.
      expect([modalShow.mock.calls.length, modalConfirm.mock.calls.length]).toEqual([0, 0]);
      expect(deleted[0]).toMatchObject({ environmentId: 'created-environment', expectedRevision: 1 });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).toBeNull());
      expect(deployed).toEqual([]);
      expect(frame().step).toBe('configure');
      expect(frame().secondary).toBeNull();
      expect(frame().revealAsk).toBeNull();
      // Nothing is left saved: the footer no longer says the press made something.
      expect(frame().created).toBe(false);
      expect(field(screen, 'project-deployments.draft.nameField').props.editable).not.toBe(false);
      await screen.unmount();
    } finally { modalShow.mockRestore(); modalConfirm.mockRestore(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('passes removeEmptyProject when discarding a draft that created its Project and rotates the Project requestKey (R4-6)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy discard new project', serverUrl: 'https://draft-steps-discard-new-project.test',
      accountId: 'alice', serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const deleted: unknown[] = [];
    const createdProjectKeys: string[] = [];
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const parsed = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            if (parsed.newProject?.requestKey) createdProjectKeys.push(parsed.newProject.requestKey);
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = parsed;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      const saved = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
        id: 'created-environment', revision: 1, serverId: `srv_${'a'.repeat(32)}`, controllerMachineId: 'runtime' }) });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: {
        ok: true, environment: saved.environment, targetLinks: saved.targetLinks.map(item => item.targetLink) } });
      homes.answer(serverId, 'POST /v1/deployments/environments/created-environment/delete', { select: body => {
        deleted.push(body);
        return { body: { ok: true, environmentId: 'created-environment', revision: 2, detached: false } };
      } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      const steps: DeploymentDraftSteps = {
        onFrame: (next) => { frames.push(next); },
        onExit: () => {},
      };
      const actions = {
        ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { actionId: 'deployments.deploy', actionArgs: input,
              deploymentReview: DeploymentApprovalReviewV1Schema.parse({ inspection: 'complete',
                environment: { id: 'created-environment', name: 'Production' },
                revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` }, machineId: 'runtime',
                services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped',
                  healthcheck: 'configured', ports: [], mounts: [] }],
                risks: [{ kind: 'privileged', service: 'web' }],
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } }) },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        },
      };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime}
          projectChoice={projectChoice} source={null} sourceId={null}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<SteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Field notes'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => { void frame().press(); });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
      await act(async () => frame().secondary!.press());
      await settle(() => expect(deleted).toHaveLength(1));
      expect(deleted[0]).toMatchObject({ environmentId: 'created-environment', expectedRevision: 1, removeEmptyProject: true });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).toBeNull());
      // Re-submitting with the same Project name must rotate newProject.requestKey so it does not replay the deleted Project.
      await act(async () => { void frame().press(); });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
      expect(createdProjectKeys.length).toBeGreaterThanOrEqual(2);
      expect(createdProjectKeys[createdProjectKeys.length - 1]).not.toBe(createdProjectKeys[0]);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([
    // The Home's own refusals (deploymentRoutes sends them typed), then a response that never arrives.
    { refusal: 'permission', answer: { status: 403, body: { ok: false, error: 'deployment_access_denied' } }, code: 'deployment_access_denied' },
    { refusal: 'changed revision', answer: { status: 409, body: { ok: false, error: 'deployment_conflict' } }, code: 'deployment_conflict' },
    { refusal: 'lost connection', answer: { dispatchThenFail: true }, code: null },
  ] as const)('a Discard refused by $refusal says the Environment is still saved and offers what can follow (UI-FIDELITY-R5 D5, SEC-BATCH-AK K6)', async ({ refusal, answer, code }) => {
    const serverId = await homes.addHome({ name: `Deploy discard refused ${refusal}`, serverUrl: `https://draft-steps-discard-refused-${refusal.replace(' ', '-')}.test`,
      accountId: 'alice', serverIdentityId: `srv_${'9'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const deleted: unknown[] = [];
    const opened: unknown[] = [];
    let refuse = true;
    let revision = 1;
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const parsed = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = parsed;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      const saved = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
        id: 'created-environment', projectSourceId: 'created-project', revision: 1, serverId: `srv_${'9'.repeat(32)}`, controllerMachineId: 'runtime' }) });
      // The content the press saved is readable, as its own Create left it.
      const content = await account.createArtifactDocument({ artifactId: saved.environment.contentArtifactId,
        header: { kind: 'deployment-environment.v1', title: 'Production' }, body: JSON.stringify(saved.content) });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { select: () => ({ body: {
        ok: true, environment: { ...saved.environment, revision, contentHeaderVersion: content.revision.headerVersion,
          contentBodyVersion: content.revision.bodyVersion }, targetLinks: saved.targetLinks.map(item => ({ ...item.targetLink, environmentId: 'created-environment' })) } }) });
      homes.answer(serverId, 'POST /v1/deployments/environments/created-environment/delete', { select: body => {
        deleted.push(body);
        if (refuse) return answer;
        return { body: { ok: true, environmentId: 'created-environment', revision: 2, detached: false } };
      } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      const steps: DeploymentDraftSteps = {
        onFrame: (next) => { frames.push(next); },
        onExit: () => {},
      };
      const actions = {
        ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { actionId: 'deployments.deploy', actionArgs: input,
              deploymentReview: DeploymentApprovalReviewV1Schema.parse({ inspection: 'complete',
                environment: { id: 'created-environment', name: 'Production' },
                revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` }, machineId: 'runtime',
                services: [{ name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped',
                  healthcheck: 'configured', ports: [], mounts: [] }],
                risks: [{ kind: 'privileged', service: 'web' }],
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' } }) },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        },
      };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime}
          projectChoice={projectChoice} source={null} sourceId={null}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={(...args) => { opened.push(args); }} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<SteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Field notes'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => { void frame().press(); });
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
      // Someone else changed it meanwhile, so the revision the press saved is no longer the current one.
      if (refusal === 'changed revision') revision = 4;
      await act(async () => frame().secondary!.press());
      await settle(() => expect(deleted).toHaveLength(1));
      const notice = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.refused')?.props;
      await settle(() => expect(notice()).toBeDefined());
      // It says what was refused and that the Environment stands, never that saving failed or that nothing was created.
      // The sheet's title names the stop; the line under it says why, without saying it twice (R6-LIVE N2).
      expect(frame().runHead?.title).toBe(translate('newApp.deploy.discardFailed'));
      expect(notice()!.reason).toBeUndefined();
      if (code) expect(notice()!.diagnosticCode).toBe(code);
      // The whole message: it claims nothing about what runs, which no refusal establishes (SEC-BATCH-AK K6).
      const stillSaved = translate('newApp.deploy.discardStillSaved', { name: 'Production', project: 'Field notes' });
      if (refusal === 'lost connection') expect(notice()!.title).toBe(translate('newApp.deploy.discardUnconfirmed', { name: 'Production' }));
      else if (refusal === 'changed revision') expect(notice()!.title).toBe(`${translate('newApp.deploy.discardChanged')} ${stillSaved}`);
      else expect(notice()!.title).toMatch(new RegExp(`${stillSaved.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u'));
      expect(frame()).toMatchObject({ refused: false, created: true });
      expect(frame().secondary).toBeNull();
      // The way on is the Environment itself; Deploy is not offered again beside it.
      expect(frame().primary).toMatchObject({ title: translate('projects.deployments.openEnvironment'), disabled: false });
      await act(async () => frame().press());
      expect(opened).toEqual([['created-environment', { projectSourceId: 'created-project', tab: 'overview' }]]);
      if (refusal === 'changed revision') {
        // Trying again would delete that change unseen, so the Environment itself is the only way on.
        expect(notice()!.action).toBeUndefined();
        expect(deleted).toHaveLength(1);
        await screen.unmount();
        return;
      }
      // Try again discards what was saved, and a lost answer is asked for with the same request.
      refuse = false;
      await settle(() => expect(notice()?.action?.disabled).not.toBe(true));
      await act(async () => { await notice()!.action!.onPress(); });
      await settle(() => expect(deleted).toHaveLength(2));
      expect(deleted[1]).toMatchObject({ environmentId: 'created-environment', expectedRevision: revision, removeEmptyProject: true });
      if (refusal === 'lost connection') expect(deleted[1]).toEqual(deleted[0]);
      await settle(() => expect(notice()).toBeUndefined());
      expect(frame()).toMatchObject({ step: 'configure', created: false });
      expect(frame().primary.title).toBe(translate('newApp.deploy.deploy'));
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('Setup is the review: when Deploy’s carried review names only what Setup showed, Setup’s one press creates and deploys (R6 D4)', async () => {
    const serverId = await homes.addHome({ name: 'Deploy setup review', serverUrl: 'https://draft-steps-deploy-setup-review.test',
      accountId: 'alice', serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const deployed: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } =
              DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime',
              contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'builtin', retainPreviousDeployments: 'builtin' } } } });
          }
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1, runtimeTargetLinkId: 'runtime-link' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const real = createDeploymentActions(account.accountLifetime);
      // The controller carries Deploy's review back: its one step runs on the Machine Setup named, so Setup showed it.
      const actions = { ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { hostReviewedChildren: { children: [{ action: { pluginId: 'fixture.platform', localId: 'runtime' },
              role: 'deploy.source', input: { machineId: 'runtime' } }] } },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          deployed.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 1, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        },
      } as typeof real;
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      function SteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind="compose" phone={false} actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<SteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
      const shownBefore = modalShow.mock.calls.length;
      await act(async () => { void frame().press(); });
      // One press: no review is appended under Setup and no dialog opens; the hand-off follows.
      await settle(() => expect(deployed).toHaveLength(1));
      await settle(() => expect(frame().step).toBe('deploying'));
      expect(screen.findAllByType(ActionConfirmationReviewFacts)).toEqual([]);
      expect(modalShow.mock.calls.length).toBe(shownBefore);
      await screen.unmount();
    } finally { modalShow.mockRestore(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('Back from Where hands the flow back to its host', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy back',
      serverUrl: 'https://draft-steps-back.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'e'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const onExit = vi.fn();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: {
          ok: true,
          sources: [],
          coverage: { complete: true, nextCursor: null },
        },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, []);
      const steps = {
        onFrame: (frame: DeploymentDraftFrame) => {
          frames.push(frame);
        },
        onExit,
      };
      const screen = await renderScreen(
        <DeploymentEnvironmentDraft
          lifetime={account.accountLifetime}
          sourceId={null}
          definitionKind="image"
          phone={false}
          actions={createDeploymentActions(account.accountLifetime)}
          steps={steps}
          onApprovalRequested={() => {}}
          onSaved={() => {}}
          onDiscard={() => {}}
        />,
      );
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(frames.length).toBeGreaterThan(0);
      });
      // Continue leads to connecting a server; Back still belongs to the host.
      expect(frames[frames.length - 1]!.primary.disabled).toBe(false);
      await act(async () => frames[frames.length - 1]!.back());
      expect(onExit).toHaveBeenCalledOnce();
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('retains the preview review on stepped fresh Compose confirmation so live container_name collision checks still mount when preview lacks deploymentReview', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy compose review',
      serverUrl: 'https://draft-steps-compose-review.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const document = 'services:\n  web:\n    image: nginx:stable\n    container_name: cedar-ridge-harbor\n';
    const authored: Record<string, unknown>[] = [];
    const committed: unknown[] = [];
    const frames: DeploymentDraftFrame[] = [];
    const reviewDigest = 'C'.repeat(43);
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'machines.setup.plan',
        tokenEpoch: 0,
        requesterInvocation: 'none',
        execute: () => ({
          targets: [{ homeId: `srv_${'c'.repeat(32)}`, machineId: 'runtime', plan: {
            desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
            exclusions: [], support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
          } }],
          review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
        }),
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'deployments.environments.create',
        tokenEpoch: 0,
        execute: (input, context) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            authored.push(intent);
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = intent;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({
              kind: 'preview',
              input: {
                ...selectors,
                controllerMachineId: 'runtime',
                contentArtifactId: 'reviewed-content',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
              },
              review: {
                creationDefaults: {
                  values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
                  sources: { controllerMachineId: 'builtin', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' },
                },
              },
            });
          }
          const parsed = DeploymentEnvironmentCreateInputV1Schema.parse(input);
          if (context.invocation.presentUserConfirmation?.reviewDigest !== reviewDigest) {
            return { reviewInput: parsed };
          }
          committed.push(parsed);
          return {
            ok: true,
            environmentId: 'created-environment',
            projectSourceId: 'created-project',
            revision: 1,
            runtimeTargetLinkId: 'runtime-link',
          };
        },
        failure: value => typeof value === 'object' && value !== null && 'reviewInput' in value
          ? {
              errorCode: 'action_interactive_review_required',
              error: 'action_interactive_review_required',
              details: { review: { actionArgs: value.reviewInput, preview: { summary: 'Review Compose creation' } }, reviewDigest },
            }
          : null,
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const actions = {
        ...createDeploymentActions(account.accountLifetime),
        deploy: async (input: Parameters<ReturnType<typeof createDeploymentActions>['deploy']>[0]) => ({
          ok: true as const,
          environmentId: input.environmentId,
          revision: 1,
          deploymentId: 'first-deploy',
          deploymentRevision: 1,
          state: 'succeeded' as const,
        }),
      };
      function SteppedComposeDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return (
          <DeploymentEnvironmentDraft
            lifetime={account.accountLifetime}
            sourceId={null}
            projectChoice={projectChoice}
            definitionKind="compose"
            initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
            phone={false}
            actions={actions}
            steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
            onApprovalRequested={() => {}}
            onSaved={() => {}}
            onDiscard={() => {}}
          />
        );
      }
      const screen = await renderScreen(<SteppedComposeDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText(document));
      await settle(() => expect(frame().primary.disabled).toBe(false));

      await act(async () => frame().press());
      const { DeploymentAddPortsFacts } = await import('@/components/approvals/DeploymentAddPortsFacts');
      await settle(() => {
        expect(screen.findByTestId('project-deployments.draft.confirmation.creation-review')).not.toBeNull();
        expect(screen.findByTestId('project-deployments.draft.confirmation.creation-review.ports')).not.toBeNull();
      });
      expect(screen.findAllByType(DeploymentAddPortsFacts)).toHaveLength(1);
      expect(screen.findAllByType(DeploymentAddPortsFacts)[0]!.props).toMatchObject({
        document,
        serverId: account.accountLifetime.scope.serverId,
        machineId: 'runtime',
      });
      expect(screen.getTextContent()).toContain('cedar-ridge-harbor');

      await act(async () => frame().press());
      await settle(() => expect(committed).toHaveLength(1));
      expect(authored).toHaveLength(1);
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('mounts DeploymentAddPortsFacts on the stepped deployments.deploy confirmation for authored Compose', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy compose ports',
      serverUrl: 'https://deploy-stepped-compose-ports.example',
      accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const document = [
      'services:',
      '  web:',
      '    image: nginx:1.27-alpine',
      '    ports:',
      '      - target: 8080',
      '        published: 32768',
      '        host_ip: 127.0.0.1',
      '        protocol: tcp',
    ].join('\n');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'machines.setup.plan',
        tokenEpoch: 0,
        requesterInvocation: 'none',
        execute: () => ({
          targets: [{ homeId: `srv_${'c'.repeat(32)}`, machineId: 'runtime', plan: {
            desiredRevision: 0, sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
            exclusions: [], support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
          } }],
          review: { machineId: 'runtime', machines: [{ machineId: 'runtime', online: true }] },
        }),
      });
      await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime',
        installationId: 'runtime-installation',
        actionId: 'deployments.environments.create',
        tokenEpoch: 0,
        execute: (input) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = intent;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({
              kind: 'preview',
              input: {
                ...selectors,
                controllerMachineId: 'runtime',
                contentArtifactId: 'reviewed-content',
                contentHeaderVersion: 1,
                contentBodyVersion: 1,
              },
              review: {
                creationDefaults: {
                  values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
                  sources: { controllerMachineId: 'builtin', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' },
                },
              },
            });
          }
          return {
            ok: true,
            environmentId: 'created-environment',
            projectSourceId: 'created-project',
            revision: 1,
            runtimeTargetLinkId: 'runtime-link',
          };
        },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const real = createDeploymentActions(account.accountLifetime);
      const actions = {
        ...real,
        deploy: async (...[input, , confirmation]: Parameters<typeof real.deploy>) => {
          const confirmed = await confirmation!({
            actionId: 'deployments.deploy',
            input,
            preview: {
              actionId: 'deployments.deploy',
              actionArgs: input,
              deploymentReview: DeploymentApprovalReviewV1Schema.parse({
                inspection: 'complete',
                environment: { id: input.environmentId, name: 'Production' },
                revision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` },
                machineId: 'runtime',
                services: [{
                  name: 'web',
                  replicas: 1,
                  resources: { cpus: null, memory: null },
                  restartPolicy: 'no',
                  healthcheck: 'absent',
                  ports: [{ bindAddress: '127.0.0.1', published: 32768, target: 8080, protocol: 'tcp' }],
                  mounts: [],
                }],
                risks: [{ kind: 'missing_reboot_restart_policy', service: 'web' }],
                target: { engine: 'native', requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' },
              }),
            },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'],
          });
          if (!confirmed) throw Object.assign(new Error('declined'), { code: 'approval_canceled' });
          return {
            ok: true as const,
            environmentId: input.environmentId,
            revision: 1,
            deploymentId: 'first-deploy',
            deploymentRevision: 1,
            state: 'succeeded' as const,
          };
        },
      };
      function SteppedComposeDeployConfirmDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return (
          <DeploymentEnvironmentDraft
            lifetime={account.accountLifetime}
            sourceId={null}
            projectChoice={projectChoice}
            definitionKind="compose"
            initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
            phone={false}
            actions={actions}
            steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
            onApprovalRequested={() => {}}
            onSaved={() => {}}
            onDiscard={() => {}}
          />
        );
      }
      const screen = await renderScreen(<SteppedComposeDeployConfirmDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText(document));
      await settle(() => expect(frame().primary.disabled).toBe(false));

      await act(async () => frame().press());
      const { DeploymentAddPortsFacts } = await import('@/components/approvals/DeploymentAddPortsFacts');
      // A Machine deploy's ask leads with what starts; the full confirmation sits behind Technical details (R3-5).
      await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk.details')).not.toBeNull());
      await screen.pressByTestIdAsync('project-deployments.draft.deployAsk.details');
      await settle(() => {
        expect(screen.findByTestId('project-deployments.draft.confirmation.deployment-review')).not.toBeNull();
        expect(screen.findByTestId('project-deployments.draft.confirmation.ports')).not.toBeNull();
      });
      expect(screen.findAllByType(DeploymentAddPortsFacts)).toHaveLength(1);
      expect(screen.findAllByType(DeploymentAddPortsFacts)[0]!.props).toMatchObject({
        document,
        serverId: account.accountLifetime.scope.serverId,
        machineId: 'runtime',
      });
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('stays inside the Deploy an app sheet when stepped creation returns an approval request (deploy-flow-final-1203 f-d13)', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy approval in sheet',
      serverUrl: 'https://deploy-stepped-approval-in-sheet.example',
      accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    const onApprovalRequested = vi.fn();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const real = createDeploymentActions(account.accountLifetime);
      const { HappyError } = await import('@/utils/errors/errors');
      const actions = {
        ...real,
        prepareCreate: async () => {
          throw new HappyError('approval_request_created', false, {
            code: 'approval_request_created',
            details: { kind: 'approval_request_created', artifactId: 'apr_fd13_sheet', actionId: 'deployments.environments.create' },
          });
        },
      };
      function SteppedApprovalDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return (
          <DeploymentEnvironmentDraft
            lifetime={account.accountLifetime}
            sourceId={null}
            projectChoice={projectChoice}
            definitionKind="compose"
            initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
            phone={false}
            actions={actions}
            steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
            onApprovalRequested={onApprovalRequested}
            onSaved={() => {}}
            onDiscard={() => {}}
          />
        );
      }
      const screen = await renderScreen(<SteppedApprovalDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      await act(async () => field(screen, 'project-deployments.draft.project.newName').props.onChangeText('Operations'));
      await act(async () => field(screen, 'project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx:1\n'));
      await settle(() => expect(frame().primary.disabled).toBe(false));

      await act(async () => frame().press());
      await settle(() => {
        expect(screen.findByTestId('project-deployments.draft.approval')).not.toBeNull();
      });
      expect(screen.getTextContent()).toContain(translate('newApp.deploy.approvalSavedTitle'));
      expect(screen.getTextContent()).toContain(translate('newApp.deploy.approvalSavedSubtitle'));
      expect(frame().step).toBe('configure');
      expect(onApprovalRequested).not.toHaveBeenCalled();
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('publishes the Railpack setup title and lead on the stepped frame while keeping non-Railpack titles intact (f-d1 Fix 2)', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy Railpack title',
      serverUrl: 'https://deploy-stepped-railpack-title.example',
      accountId: 'alice',
      serverIdentityId: `srv_${'r'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-railpack', {
        body: {
          ok: true,
          canManage: true,
          source: {
            id: 'source-railpack',
            revision: 1,
            name: 'storefront',
            owner: { kind: 'account', accountId: 'alice' },
            audience: [],
            createdByAccountId: 'alice',
            repository: {
              provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
              repository: { nameWithOwner: 'alice/storefront', cloneUrl: 'https://github.com/alice/storefront.git' },
              protocol: 'https',
            },
            defaultRef: 'main',
          },
        },
      });
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const actions = createDeploymentActions(account.accountLifetime, 'source-railpack');
      function RailpackSteppedDraft() {
        return (
          <DeploymentEnvironmentDraft
            lifetime={account.accountLifetime}
            sourceId="source-railpack"
            initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
            prepareRailpack={{ scope: account.accountLifetime.scope, recognized: null }}
            phone={false}
            actions={actions}
            steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
            onApprovalRequested={() => {}}
            onSaved={() => {}}
            onDiscard={() => {}}
          />
        );
      }
      const screen = await renderScreen(<RailpackSteppedDraft />);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().source?.repository).toBe(true));
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));

      expect(frame().runsOn?.heading).toBe(translate('newApp.deploy.setupTitleRailpack'));
      expect(frame().runsOn?.heading).toBe('How should it build?');
      // Nothing was read yet, so Setup never says its fields come from what was found.
      expect(frame().runsOn?.lead).toBe(translate('newApp.deploy.setupLeadRailpackUnread'));
      expect(screen.getTextContent()).toContain('Automatic');
      await screen.unmount();

      // A Compose file on a Machine runs as it is: its own Setup question, never the Railpack one (UI-FIDELITY-R3 R3-3).
      frames.length = 0;
      const composeActions = createDeploymentActions(account.accountLifetime);
      function ComposeSteppedDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return (
          <DeploymentEnvironmentDraft
            lifetime={account.accountLifetime}
            sourceId={null}
            projectChoice={projectChoice}
            definitionKind="compose"
            initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
            phone={false}
            actions={composeActions}
            steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
            onApprovalRequested={() => {}}
            onSaved={() => {}}
            onDiscard={() => {}}
          />
        );
      }
      const composeScreen = await renderScreen(<ComposeSteppedDraft />);
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));

      expect(frame().runsOn?.heading).toBe(translate('newApp.deploy.setupTitleRun'));
      expect(frame().runsOn?.lead).toBe(translate('newApp.deploy.setupLeadCompose'));
      await composeScreen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it.each([true, false] as const)(
    'renders the three Setup field pairs in order and places Production beside Restarts (alwaysOnSlot=%s, f-d1 Fix 3)',
    async (withAlwaysOnSlot) => {
      const serverId = await homes.addHome({
        name: `Deploy setup pairs ${withAlwaysOnSlot}`,
        serverUrl: `https://deploy-stepped-pairs-${withAlwaysOnSlot}.example`,
        accountId: 'alice',
        serverIdentityId: `srv_${(withAlwaysOnSlot ? 'a' : 'b').repeat(32)}`,
        currentAccount: true,
      });
      const account = await captureLazyActionAccountContext(serverId);
      const previous = storage.getState();
      const frames: DeploymentDraftFrame[] = [];
      try {
        // A plan that can't be read offers no Always-On, so Setup has no field of its own beside the Machine.
        homes.answer(serverId, 'GET /v1/account/plan', { status: 500, body: { error: 'internal_error' } });
        homes.answer(serverId, 'GET /v1/projects/sources', {
          body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
        });
        await publishMachineInventoryForTest(account.accountLifetime.scope, [
          createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
        ]);
        const { View } = await import('react-native');
        const { HappierField, HappierFieldRow, HappierToggle } = await import('@happier-dev/plugin-ui/presentation');
        const actions = createDeploymentActions(account.accountLifetime);
        function SetupPairsDraft() {
          const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
          return (
            <DeploymentEnvironmentDraft
              lifetime={account.accountLifetime}
              sourceId={null}
              projectChoice={projectChoice}
              definitionKind="compose"
              initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
              alwaysOnSlot={withAlwaysOnSlot ? <View testID="test.alwaysOnSlot" /> : undefined}
              phone={false}
              actions={actions}
              steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
              onApprovalRequested={() => {}}
              onSaved={() => {}}
              onDiscard={() => {}}
            />
          );
        }
        const screen = await renderScreen(<SetupPairsDraft />);
        const frame = () => frames[frames.length - 1]!;
        const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
        await settle(() => expect(frame().primary.disabled).toBe(false));
        await act(async () => frame().press());
        await settle(() => expect(frame().step).toBe('configure'));

        const placeSection = screen.findByTestId('project-deployments.draft.map.place');
        expect(placeSection).not.toBeNull();
        const hasTestId = (root: NonNullable<typeof placeSection>, id: string) =>
          root.findAll(node => node.props.testID === id).length > 0;
        const rows = placeSection!.findAllByType(HappierFieldRow);
        const rowIds = rows.map(row => row.props.testID);

        if (withAlwaysOnSlot) {
          expect(rowIds).toEqual([
            'project-deployments.draft.pair.target',
            'project-deployments.draft.pair.environment',
            'project-deployments.draft.pair.restarts',
            // A new Project is a field pair like the rest (Project | Project name), never a section of its own (R3-1).
            'project-deployments.draft.project.pair',
          ]);
          expect(hasTestId(rows[0]!, 'project-deployments.draft.machine')).toBe(true);
          expect(hasTestId(rows[0]!, 'test.alwaysOnSlot')).toBe(true);
        } else {
          // Machine must NOT pair with Restarts when alwaysOnSlot is absent.
          expect(rowIds).toEqual([
            'project-deployments.draft.pair.environment',
            'project-deployments.draft.pair.restarts',
            'project-deployments.draft.project.pair',
          ]);
          expect(hasTestId(placeSection!, 'project-deployments.draft.machine')).toBe(true);
        }

        const envRow = rows.find(row => row.props.testID === 'project-deployments.draft.pair.environment')!;
        expect(hasTestId(envRow, 'project-deployments.draft.name')).toBe(true);

        const restartsRow = rows.find(row => row.props.testID === 'project-deployments.draft.pair.restarts')!;
        // An unmanaged Machine has no restart choice: Production takes the pair's first half, never the right half beside
        // an empty cell (UI-FIDELITY-R3 R3-2).
        expect((restartsRow.props.children as readonly React.ReactElement[])[0]!.key).toBe('production');
        const productionField = restartsRow.findAllByType(HappierField)
          .find(node => node.props.testID === 'project-deployments.draft.productionField');
        expect(productionField).toBeDefined();
        expect(productionField!.props.label).toBe(translate('projects.deployments.production'));
        expect(productionField!.props.hint).toBe(translate('projects.deployments.productionHint'));

        const toggle = productionField!.findAllByType(HappierToggle)
          .find(node => node.props.testID === 'project-deployments.draft.production');
        expect(toggle).toBeDefined();
        expect(toggle!.props.value).toBe(true);
        await act(async () => toggle!.props.onChange(false));
        expect(
          restartsRow.findAllByType(HappierToggle)
            .find(node => node.props.testID === 'project-deployments.draft.production')!.props.value,
        ).toBe(false);
        expect(restartsRow.findAllByType(HappierField)
          .find(node => node.props.testID === 'project-deployments.draft.productionField')!.props.hint)
          .toBe(translate('newApp.deploy.productionHint'));

        await screen.unmount();
      } finally {
        standardCleanup();
        account.dispose();
        storage.setState(previous);
      }
    },
  );

  it('pairs Branch|Build with and Start command|Port in stepped Railpack Setup and folds Repository folder, Framework, Builds on and Review setup into More build settings (f-d1)', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy Railpack compact',
      serverUrl: 'https://deploy-stepped-railpack-compact.example',
      accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-railpack-compact', {
        body: {
          ok: true,
          canManage: true,
          source: {
            id: 'source-railpack-compact',
            revision: 1,
            name: 'storefront',
            owner: { kind: 'account', accountId: 'alice' },
            audience: [],
            createdByAccountId: 'alice',
            repository: {
              provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
              repository: { nameWithOwner: 'fathom/storefront', cloneUrl: 'https://github.com/fathom/storefront.git' },
              protocol: 'https',
            },
            defaultRef: 'main',
          },
        },
      });
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() }),
      ]);
      const { HappierFieldRow } = await import('@happier-dev/plugin-ui/presentation');
      const actions = createDeploymentActions(account.accountLifetime, 'source-railpack-compact');
      const screen = await renderScreen(
        <DeploymentEnvironmentDraft
          lifetime={account.accountLifetime}
          sourceId="source-railpack-compact"
          initialStep="configure"
          initialTargetKey={OWN_SERVER_DEPLOYMENT_TARGET_V1.id}
          prepareRailpack={{
            scope: account.accountLifetime.scope,
            recognized: {
              status: 'ready',
              facts: {
                rootFiles: { dockerfile: 'absent', compose: 'absent' },
                environmentExample: 'absent',
                partial: false,
                applications: [
                  {
                    file: 'package.json',
                    framework: 'next',
                    runtime: { name: 'node', version: '22' },
                    build: null,
                    start: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'start' },
                    port: 3000,
                  },
                ],
              },
            },
          }}
          phone={false}
          actions={actions}
          steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
          onApprovalRequested={() => {}}
          onSaved={() => {}}
          onDiscard={() => {}}
        />,
      );
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await settle(() => expect(frame().source?.repository).toBe(true));
      await settle(() => expect(frame().step).toBe('configure'));

      const codeSection = screen.findByTestId('project-deployments.draft.map.code');
      expect(codeSection).not.toBeNull();
      const hasTestId = (root: NonNullable<typeof codeSection>, id: string) =>
        root.findAll(node => node.props.testID === id).length > 0;
      const codeRows = codeSection!.findAllByType(HappierFieldRow);
      expect(codeRows.map(row => row.props.testID)).toEqual([
        'project-deployments.draft.pair.build',
        'project-deployments.draft.pair.railpack',
      ]);
      expect(hasTestId(codeRows[0]!, 'project-deployments.draft.ref')).toBe(true);
      expect(hasTestId(codeRows[0]!, 'project-deployments.draft.buildStrategy:compose')).toBe(true);
      expect(hasTestId(codeRows[0]!, 'project-deployments.draft.buildStrategy:railpack')).toBe(true);
      expect(hasTestId(codeRows[1]!, 'project-deployments.draft.railpack.start')).toBe(true);
      expect(hasTestId(codeRows[1]!, 'project-deployments.draft.railpack.port')).toBe(true);

      // The recognized command is a hint. A typed command is the override.
      const railpackStart = field(screen, 'project-deployments.draft.railpack.start');
      expect(railpackStart.props.placeholder).toBe('start');
      expect(railpackStart.props.value).toBe('');
      expect(field(screen, 'project-deployments.draft.railpack.port').props.value).toBe('3000');
      expect(screen.findByTestId('project-deployments.draft.railpack.foundCaption')?.props.children).toBe('Railpack found Next.js');
      expect(screen.getTextContent()).not.toContain('fathom/storefront');

      // Direct edits update the inputs.
      await act(async () => screen.changeTextByTestId('project-deployments.draft.railpack.start', 'npm run serve'));
      await act(async () => screen.changeTextByTestId('project-deployments.draft.railpack.port', '8080'));
      expect(field(screen, 'project-deployments.draft.railpack.start').props.value).toBe('npm run serve');
      expect(field(screen, 'project-deployments.draft.railpack.port').props.value).toBe('8080');

      // More build settings starts collapsed and reveals Repository folder, Framework, Builds on and Review setup.
      expect(screen.findByTestId('project-deployments.draft.railpack.moreSettings')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.moreSettings.body')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.builder')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.setup')).toBeNull();
      expect(screen.getTextContent()).toContain('More build settings');
      expect(screen.getTextContent()).toContain('app folder, framework · as found');

      await act(async () => screen.findByTestId('project-deployments.draft.railpack.moreSettings')!.props.onPress());
      expect(screen.findByTestId('project-deployments.draft.railpack.moreSettings.body')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.root.row')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.framework.row')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.builder')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.railpack.setup')).not.toBeNull();

      // Auto-stays open when root is invalid even if the user clicks the toggle to collapse it.
      await act(async () => screen.findByTestId('project-deployments.draft.railpack.root.change')!.props.onPress());
      await act(async () => screen.changeTextByTestId('project-deployments.draft.railpack.root', '../escape'));
      await act(async () => screen.findByTestId('project-deployments.draft.railpack.moreSettings')!.props.onPress());
      expect(screen.findByTestId('project-deployments.draft.railpack.moreSettings.body')).not.toBeNull();

      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });
});

function field(screen: Awaited<ReturnType<typeof renderScreen>>, id: string) {
  return screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
}

function catalogTemplate(title: string, domains: DeploymentTemplateV1['domains']): DeploymentTemplateV1 {
  return { schemaVersion: 1, title, compose: { document: 'services:\n  app:\n    image: nginx:1\n', services: ['app'], profiles: [] },
    domains, variables: [], generatedSecrets: [], volumes: [] };
}

async function readUmamiTemplate() {
  const sourceId = 'services';
  const index = { umami: { slogan: 'Web analytics', port: '3000' } };
  // Relevant input from Coolify's Umami template, acquired through the real catalog normalizer.
  const document = [
    'services:',
    '  umami:',
    '    image: ghcr.io/umami-software/umami:3.5.0',
    '    environment:',
    '      - SERVICE_URL_UMAMI_3000',
    '      - DATABASE_URL=postgres://$SERVICE_USER_POSTGRES:$SERVICE_PASSWORD_POSTGRES@postgresql:5432/$POSTGRES_DB',
    '      - APP_SECRET=$SERVICE_PASSWORD_64_UMAMI',
    '  postgresql:',
    '    image: postgres:16-alpine',
    '    environment:',
    '      - POSTGRES_USER=$SERVICE_USER_POSTGRES',
    '      - POSTGRES_PASSWORD=$SERVICE_PASSWORD_POSTGRES',
    '      - POSTGRES_DB=${POSTGRES_DB:-umami}',
  ].join('\n');
  const registry = createRegistryHostV1({
    host: 'node',
    readSources: async () => [{ id: sourceId, title: 'Service templates',
      url: 'https://templates.example/service-templates.json', format: 'coolify-templates',
      kinds: ['app'], enabled: true, addedAt: 1, origin: { kind: 'user' }, removable: true }],
    http: {
      getJson: async () => ({ ok: true, fetchedAt: 1, value: index }),
      getText: async url => ({ ok: true, fetchedAt: 1,
        value: url.endsWith('/service-templates.json') ? JSON.stringify(index) : document }),
      getBytes: async () => { throw new Error('Unexpected byte read'); },
    },
  });
  const itemId = 'umami';
  const response = await registry.fetchRequest({ op: 'read', kind: 'app', sourceId, itemId });
  if (response.op !== 'read' || response.item.payload.kind !== 'app' || response.item.payload.state !== 'ready'
    || !response.item.summary.version) throw new Error('Expected a ready Umami template');
  return { template: response.item.payload.app,
    templateRef: { sourceId, itemId, version: response.item.summary.version, ref: response.item.payload.ref } };
}
