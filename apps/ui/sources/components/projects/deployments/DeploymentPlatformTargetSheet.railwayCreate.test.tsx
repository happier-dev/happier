import { machineMetadataKeysFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createPluginHttpFixture,
  createPluginTestkit,
  createTestResourceInvocationContext,
} from '@happier-dev/plugin-sdk/testing';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { PluginProjectedActionV2Schema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveInputTypeOptions } from '@happier-dev/protocol/inputs/inputTypeRuntime';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import * as railway from '../../../../../../packages/plugins/deploy-railway/src/index';
import {
  act,
  pressTestInstanceAsync,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import {
  createMachineFixture,
  createMachineMetadataFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { t } from '@/text';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
      settleTransientConfirmations: false,
    }).module,
);
vi.mock(
  '@/components/ui/popover/Popover',
  async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
      importOriginal as never,
    ) as never,
);
const receiverRpc = vi.hoisted(() => ({ call: vi.fn() }));
const desktopHttp = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/utils/platform/tauri/transferFetch', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/utils/platform/tauri/transferFetch')>(),
  resolveTauriRuntimeFetch: async () => desktopHttp.enabled ? globalThis.fetch : null,
}));
const teamCatalogState = vi.hoisted(() => ({
  catalog: {
    resources: [] as Array<Record<string, unknown>>,
    declarationContext: { kind: 'unavailable' as const },
    displayNames: {},
    teamNameById: {},
    homeNameByTeamId: {},
    resourceStatusByKey: new Map<string, { kind: 'current' }>(),
    current: true,
    condition: null,
    reload: async () => {},
  },
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({
  useFeatureEnabled: (featureId: string) => featureId === 'teams.credentialResources',
}));
vi.mock('@/hooks/teams/useHomeTeamCredentialModelCatalog', () => ({
  useHomeTeamCredentialModelCatalog: () => teamCatalogState.catalog,
}));
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () =>
    (
      await import('@/dev/testkit/mocks/serverScopedRpc')
    ).createServerScopedMachineRpcBoundaryMock(receiverRpc.call),
);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } =
  await import('@/dev/testkit/harness/portableAccountPlugin');
const { createDeploymentActions } = await import('./deploymentActions');
const { showDeploymentPlatformTargetSheet } =
  await import('./DeploymentPlatformTargetSheet');
const { readDeploymentPlatformTargets } = await import('./platformTargetLink');
const { ModalProvider, Modal } = await import('@/modal');
const { ConnectedAccountPurposeTargetChooser } =
  await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
const { ActionInputFields } =
  await import('@/components/sessions/actions/ActionInputFields');
const { SurfaceStateCard } =
  await import('@/components/ui/surfaces/SurfaceStateCard');
const { SegmentedChoiceItem } =
  await import('@/components/ui/lists/SegmentedChoiceItem');

afterEach(async () => {
  await act(async () => Modal.hideAll());
  standardCleanup();
});

const json = (value: unknown) => ({
  status: 200,
  headers: {},
  body: new TextEncoder().encode(JSON.stringify(value)),
});
const page = { hasNextPage: false, endCursor: null };

/**
 * The person creates a Railway project from the project picker of Existing. A just-created project has no services,
 * so Existing says what follows instead of a silent empty Service field, and New then carries the created project
 * and its environment. New's own "New Project…" is proven in DeploymentPlatformTargetSheet.test.
 */
it.each(['personal', 'team-member', 'team-owner', 'restricted-member'] as const)(
  'submits Railway creation from the real picker through the App transport (%s)',
  async (requester) => {
    desktopHttp.enabled = requester !== 'personal';
    const restricted = requester === 'restricted-member';
    const accountId = requester === 'team-member' || restricted ? 'railway-create-member' : 'railway-create-owner';
    const sharedMachine = restricted ? {
      custodian: { accountId: 'railway-create-machine-owner', displayName: 'Team computer owner' },
      sharedMachineRole: 'manage' as const,
      accessClass: 'restricted' as const,
    } : {};
    const teamId = 'railway-create-team';
    const resourceId = 'railway-create-share';
    const projectSourceId = 'orders-source';
    const account = {
      service: {
        pluginId: 'happier.machine.railway',
        localId: 'railway-account',
      },
      accountId: 'railway-token',
    };
    const teamResource = requester === 'personal' ? null : {
      teamId,
      selection: { source: 'team_resource' as const, resourceId, deliveryMode: 'brokered' as const },
    };
    teamCatalogState.catalog.resources = teamResource ? [{
      id: resourceId,
      teamId,
      label: 'Team Railway',
      readiness: { kind: 'available' },
      sourcePresentation: { kind: 'connected_service', service: account.service },
      connectedServiceSelections: [teamResource.selection],
    }] : [];
    teamCatalogState.catalog.resourceStatusByKey = new Map(
      teamResource ? [[`${teamId}:${resourceId}`, { kind: 'current' }]] : [],
    );
    const credentials = {
      token: createAccountTokenForTests(accountId, { currentAccount: true }),
      secret: encodeBase64(new Uint8Array(32).fill(23), 'base64url'),
    };
    const serverId = await homes.addHome({
      name: 'Railway create',
      serverUrl: 'https://railway-create.test',
      serverIdentityId: `srv_${'c'.repeat(32)}`,
      accountId,
      currentAccount: true,
      accountEncryptionMode: 'e2ee',
      credentials,
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
      body: createAccountEncryptionCurrentnessFixtureForCredentials(
        credentials,
      ),
    });
    const context = await captureLazyActionAccountContext(serverId);
    const { manifest } = railway;
    const installed = await installPortableAccountPluginReleaseForTest({
      manifest,
      activate: railway.activateAccount,
      accountLifetime: context.accountLifetime,
      publishProjection: true,
    });
    const qualified = (localId: string) =>
      buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId });
    const definitions = manifest.contributes.inputTypes ?? [];
    receiverRpc.call.mockResolvedValue({
      protocolVersion: 1,
      projection: PluginProjectionV2Schema.parse({
        v: 2,
        generation: 1,
        actionsById: Object.fromEntries(
          Object.entries(installed.projection.actionsById).map(([id, action]) => [
            id,
            Object.fromEntries(
              Object.entries(action).filter(([field]) =>
                Object.hasOwn(PluginProjectedActionV2Schema.shape, field),
              ),
            ),
          ]),
        ),
        familiesById: {
          inputTypes: {
            family: 'inputTypes',
            entriesById: Object.fromEntries(
              definitions.map((definition) => [
                qualified(definition.id),
                {
                  id: qualified(definition.id),
                  pluginId: manifest.id,
                  pluginVersion: manifest.version,
                  definition,
                },
              ]),
            ),
          },
        },
        resourcesById: Object.fromEntries(
          (manifest.contributes.resources ?? [])
            .filter((resource) => resource.source === 'dynamic')
            .map((resource) => [
              qualified(resource.id),
              {
                pluginId: manifest.id,
                id: resource.id,
                resourceKind: resource.kind,
                scope: resource.scope,
                execution: resource.execution,
                accountRuntimeDeclared: true,
              },
            ]),
        ),
      }),
    });
    // One Railway workspace with one older project; the created project starts with its production environment and no services.
    const projects = [{ id: 'warehouse-project', name: 'Warehouse orders' }];
    const creates: unknown[] = [];
    const kit = await createPluginTestkit({
      manifest,
      module: railway,
      services: {
        connectedAccounts: {
          async getBinding(purpose: string) {
            return {
              purpose,
              account,
              service: account.service,
              target: { kind: 'account', displayName: 'Cedar Invoicing' },
            };
          },
          async materialize() {
            return { kind: 'environment', env: {} };
          },
        } as unknown as NonNullable<Parameters<typeof createPluginTestkit>[0]['services']>['connectedAccounts'],
        http: createPluginHttpFixture({
          async request(raw) {
            const { query, variables } = JSON.parse(
              new TextDecoder().decode(raw.body),
            );
            if (query.includes('projectCreate')) {
              creates.push(variables.input);
              projects.push({
                id: 'orders-project',
                name: variables.input.name,
              });
              return json({
                data: {
                  projectCreate: {
                    id: 'orders-project',
                    name: variables.input.name,
                    workspaceId: variables.input.workspaceId,
                    environments: {
                      edges: [
                        {
                          node: { id: 'orders-production', name: 'production' },
                        },
                      ],
                    },
                  },
                },
              });
            }
            if (query.includes('serviceInstances'))
              return json({
                data: {
                  environment: {
                    id: variables.environmentId,
                    projectId: variables.projectId,
                    serviceInstances: { edges: [], pageInfo: page },
                  },
                },
              });
            if (query.includes('environments('))
              return json({
                data: {
                  project: {
                    environments: {
                      edges: [
                        {
                          node: {
                            id:
                              variables.projectId === 'orders-project'
                                ? 'orders-production'
                                : 'warehouse-production',
                            name: 'production',
                          },
                        },
                      ],
                      pageInfo: page,
                    },
                  },
                },
              });
            if (query.includes('projects('))
              return json({
                data: {
                  projects: {
                    edges: projects.map((node) => ({ node })),
                    pageInfo: page,
                  },
                },
              });
            if (query.includes('workspaces'))
              return json({
                data: {
                  me: { workspaces: [{ id: 'workshop', name: 'Workshop' }] },
                  externalWorkspaces: [],
                },
              });
            throw new Error(`Unexpected Railway query: ${query}`);
          },
        }),
      },
    });
    try {
      const target = readDeploymentPlatformTargets([{ manifest: PluginPortableReleaseManifestV1Schema.parse(manifest) }])[0]!;
      const declaredFields = (actionId: string) =>
        actionId === target.create?.actionId
          ? (target.create?.fields ?? [])
          : actionId === target.inspectActionId
            ? target.fields
            : (((manifest.contributes.actions ?? []).find(
                (action) => action.id === 'project-create',
              )?.inputHints as { fields?: readonly { path: string; inputType?: typeof target.fields[number]['inputType'] }[] } | undefined)?.fields ?? []);
      const machineId = 'railway-create-controller';
      const installationId = 'railway-create-installation';
      const optionsActionId = getActionSpec('action.options.resolve').id;
      const workspaceDrafts: unknown[] = [];
      const boundary = await answerExternalActionAccountForHome(
        homes,
        serverId,
        {
          actionId: optionsActionId,
          machineId,
          installationId,
          tokenEpoch: 0,
          ...sharedMachine,
          requesterInvocation: restricted ? 'optional' : 'required',
          failure: (result) => readActionFailureEnvelope(result),
          execute: async (raw: unknown) => {
            const input = getActionSpec('action.options.resolve').inputSchema.parse(raw);
            if (input.fieldPath === 'workspaceId') {
              workspaceDrafts.push(input.draftInput);
            }
            const identity = declaredFields(input.actionId ?? '').find(
              (field) => field.path === input.fieldPath,
            )?.inputType;
            if (!identity || 'hostType' in identity || !input.fieldPath)
              throw new Error(
                `Expected a declared Railway field: ${input.fieldPath}`,
              );
            const result = await resolveInputTypeOptions({
              identity,
              ctx: {},
              query: {
                fieldPath: input.fieldPath,
                draftInput: input.draftInput,
              },
              readFailure: readActionFailureEnvelope,
              deps: {
                async resolveInputType(ref) {
                  const definition = definitions.find(
                    (entry) => entry.id === ref.localId,
                  );
                  return definition
                    ? {
                        identity: ref,
                        occurrenceId: installationId,
                        definition,
                      }
                    : null;
                },
                async readInputTypeResource({ resource, query }) {
                  const runtime = kit.registration(
                    'resources',
                    resource.localId,
                  );
                  if (!runtime)
                    throw new Error('Expected the Railway options Resource');
                  try {
                    const value = await runtime.read(
                      createTestResourceInvocationContext({
                        query,
                        async readAction(ref, payload) {
                          try {
                            return {
                              ok: true,
                              result: await kit.invokeAction(
                                ref.localId,
                                payload,
                                { surface: 'plugin' },
                              ),
                            };
                          } catch (error) {
                            if (!isPluginError(error)) throw error;
                            return {
                              ok: false,
                              errorCode: error.code,
                              error: error.message,
                            };
                          }
                        },
                      }),
                    );
                    return JSON.parse(
                      typeof value === 'string'
                        ? value
                        : new TextDecoder().decode(value),
                    );
                  } catch (error) {
                    if (!isPluginError(error)) throw error;
                    return {
                      ok: false,
                      errorCode: error.code,
                      error: error.message,
                    };
                  }
                },
              },
            });
            return result.ok
              ? {
                  actionId: input.actionId,
                  fieldPath: input.fieldPath,
                  optionsSourceId: null,
                  options: result.result,
                }
              : result;
          },
        },
      );
      let writeDispatches = 0;
      await answerExternalActionAccountForHome(homes, serverId, {
        actionId: ACTION_INVOKE_ACTION_ID_V1,
        machineId,
        installationId,
        tokenEpoch: 0,
        ...sharedMachine,
        requesterInvocation: 'required',
        execute: (raw, { target }) => {
          writeDispatches++;
          expect(target.machineId).toBe(machineId);
          const input = getActionSpec(
            ACTION_INVOKE_ACTION_ID_V1,
          ).inputSchema.parse(raw);
          return kit.invokeAction(input.action.localId, input.input ?? {});
        },
      });
      const { encryption } = await context.resolveAccountEncryption();
      const installationMlDsa65PublicKey = boundary.machine.installationMlDsa65PublicKey;
      if (!encryption || !installationMlDsa65PublicKey)
        throw new Error('Expected the encrypted Account and Machine');
      const encryptor = await encryption.openEncryption(null);
      const metadata = createMachineMetadataFixture(machineMetadataKeysFixture(installationMlDsa65PublicKey));
      boundary.machine.metadata = encodeBase64(
        (await encryptor.encrypt([metadata]))[0]!,
        'base64',
      );
      await publishMachineInventoryForTest(context.accountLifetime.scope, [
        createMachineFixture({
          id: machineId,
          installationId,
          installationMlDsa65PublicKey,
          metadata,
          activeAt: Date.now(),
          storageMode: 'e2ee',
          dataEncryptionKey: boundary.machine.dataEncryptionKey,
          access: boundary.machine.access,
          ...(restricted ? { accessClass: 'restricted' as const } : {}),
        }),
      ]);
      homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, {
        body: {
          ok: true,
          canManage: true,
          source: {
            id: projectSourceId,
            revision: 1,
            name: 'Orders API',
            owner: teamResource ? { kind: 'team', teamId } : { kind: 'account', accountId },
            audience: [],
            createdByAccountId: accountId,
            defaultRef: 'main',
            repository: {
              provider: {
                id: 'github',
                kind: 'github',
                displayName: 'GitHub',
                baseUrl: 'https://github.com',
              },
              repository: {
                nameWithOwner: 'cedar/orders-api',
                defaultBranch: 'main',
              },
              protocol: 'https',
            },
          },
        },
      });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' },
      });

      const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);
      try {
        await act(async () =>
          showDeploymentPlatformTargetSheet({
            name: 'Orders API',
            environment: {
              id: 'environment',
              revision: 4,
              definition: { kind: 'repository' },
              projectSourceId,
              controllerMachineId: machineId,
            },
            ownerAccountId: accountId,
            lifetime: context.accountLifetime,
            actions: createDeploymentActions(context.accountLifetime, ''),
            onApproval: () => {},
            initialTargetKey: target.key,
          }),
        );
        await waitForHomeGovernance(() =>
          expect(
            screen.root.findAllByType(ConnectedAccountPurposeTargetChooser),
          ).toHaveLength(1),
        );
        await act(async () =>
          screen.root
            .findByType(ConnectedAccountPurposeTargetChooser)
            .props.onChange(teamResource ? null : { kind: 'account', account }, teamResource),
        );
        const mode = () =>
          screen.root
            .findAllByType(SegmentedChoiceItem)
            .find(
              (node) =>
                node.props.testID === 'project-deployments.platform.mode',
            )!;
        const projectRow = () =>
          screen.root
            .findAllByType(ActionInputFields)
            .find(
              (node) => node.props.fields[0]?.path === 'providerAccountId',
            )!;
        const trigger = () =>
          screen.root
            .findAllByType('Pressable' as never)
            .find((node) =>
              String(node.props.accessibilityLabel ?? '').startsWith(
                'Project:',
              ),
            );
        await waitForHomeGovernance(() =>
          expect(trigger(), screen.getTextContent()).toBeDefined(),
        );
        await waitForHomeGovernance(() =>
          expect(
            projectRow().props.resolveFieldOptions.state?.(
              projectRow().props.fields[0],
            )?.status,
          ).toBe('ready'),
        );
        // The only Project and its Environment are chosen for the person first; their answers redraw the rows.
        await waitForHomeGovernance(() =>
          expect(
            screen.root
              .findAllByType('Pressable' as never)
              .map((node) => String(node.props.accessibilityLabel ?? '')),
          ).toEqual(
            expect.arrayContaining([
              expect.stringMatching(/^Project: Warehouse orders/),
              expect.stringMatching(/^Environment: production/),
            ]),
          ),
        );
        await pressTestInstanceAsync(trigger());
        const createChoice = () => screen.root
          .findAllByType('Pressable' as never)
          .find((node) =>
            String(node.props.accessibilityLabel ?? '').startsWith(
              'Create Railway project',
            ),
          );
        await waitForHomeGovernance(() =>
          expect(createChoice()).toBeDefined(),
        );
        await pressTestInstanceAsync(createChoice());
        const form = () =>
          screen.root
            .findAllByType(ActionInputFields)
            .find((node) =>
              node.props.fields.some(
                (field: { path: string }) => field.path === 'name',
              ),
            )!;
        await waitForHomeGovernance(() => expect(form()).toBeDefined());
        const workspace = form().props.fields.find((field: { path: string }) => field.path === 'workspaceId')!;
        expect(workspace).toBeDefined();
        await waitForHomeGovernance(() => expect(workspaceDrafts).toContainEqual(expect.objectContaining({
          machineId, serverId: context.accountLifetime.scope.serverId,
        })));
        await waitForHomeGovernance(() => {
          const state = form().props.resolveFieldOptions.state?.(workspace);
          expect(state, JSON.stringify(state)).toMatchObject({
            status: 'ready', options: [expect.objectContaining({ value: 'workshop', label: 'Workshop' })],
          });
        });
        await act(async () => form().props.onPatch({ workspaceId: form().props.resolveFieldOptions(workspace)[0]!.value }));
        await act(async () => form().props.onPatch({ name: 'Orders API' }));
        await screen.pressByTestIdAsync(
          'plugin-contributed-action-form-submit',
        );
        await waitForHomeGovernance(() =>
          expect(
            screen.findByTestId('app-shell-confirmation-confirm'),
            screen.getTextContent(),
          ).not.toBeNull(),
        );
        await pressTestInstanceAsync(
          screen.findByTestId('app-shell-confirmation-confirm'),
        );
        if (restricted) {
          await waitForHomeGovernance(() =>
            expect(screen.getTextContent()).toContain(t('errors.sessionOnOthersMachineUnavailable')),
          );
          expect(writeDispatches).toBe(0);
          expect(creates).toEqual([]);
          expect(projectRow().props.input.providerAccountId).toBe('warehouse-project');
          return;
        }
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(creates, screen.getTextContent()).toEqual([
            { name: 'Orders API', workspaceId: 'workshop' },
          ]);
          expect(
            projectRow().props.input.providerAccountId,
            screen.getTextContent(),
          ).toBe('orders-project');
        });
        if (teamResource) expect(writeDispatches).toBe(1);

        // Existing on a project with no services settles empty, with no error card and no Retry, and its next step
        // beside the empty line leads to New.
        const service = () => screen.root.findAllByType(ActionInputFields)
          .find((node) => node.props.fields[0]?.path === 'providerEnvironment');
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(service()?.props.resolveFieldOptions.state?.(service()!.props.fields[0]), screen.getTextContent())
            .toMatchObject({ status: 'ready', options: [] });
          expect(screen.findByTestId('project-deployments.platform.createNew'), screen.getTextContent()).not.toBeNull();
        });
        expect(mode().props.value).toBe('existing');
        expect(screen.root.findAllByType(SurfaceStateCard)
          .filter((card) => card.props.testID === 'project-deployments.platform.choicesFailed')).toEqual([]);
        expect(screen.findByTestId('project-deployments.platform.check')?.props.disabled).toBe(true);
        // An empty choice with a next step draws no dead field box: it says it is empty and offers the step.
        expect(screen.root.findAllByType('Pressable' as never)
          .filter((node) => String(node.props.accessibilityLabel ?? '').startsWith('Service'))).toEqual([]);
        const existingLead = screen.findByTestId('project-deployments.platform.lead')?.props.children;
        expect(existingLead).toEqual(expect.any(String));
        await screen.pressByTestIdAsync('project-deployments.platform.createNew');
        // New carries the created project and its environment: Create and link is the next step, nothing re-chosen.
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(mode().props.value).toBe('create');
          expect(projectRow().props.input, screen.getTextContent()).toMatchObject({
            providerAccountId: 'orders-project',
            providerEnvironment: { kind: 'native', selection: { projectId: 'orders-project', environmentId: 'orders-production' } },
            resourceName: 'orders-api',
            productionBranch: 'main',
          });
          expect(screen.findByTestId('project-deployments.platform.create')?.props.disabled, screen.getTextContent()).toBe(false);
        });
        expect(screen.findByTestId('project-deployments.platform.check')).toBeNull();
        // The sheet's lead says what this mode does: New creates at the provider, so it no longer claims nothing changes there.
        const newLead = screen.findByTestId('project-deployments.platform.lead')?.props.children;
        expect(newLead).toEqual(expect.any(String));
        expect(newLead).not.toBe(existingLead);
        expect(creates).toHaveLength(1);
      } finally {
        await screen.unmount();
      }
    } finally {
      await kit.dispose();
      await installed.dispose();
      context.dispose();
      await homes.reset();
    }
  },
);
