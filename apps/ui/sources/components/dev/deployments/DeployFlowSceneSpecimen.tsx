import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  createDeploymentReadControllerV1,
  createDeploymentReceiptArtifactHeaderV1,
  projectDeploymentReceiptHistoryPageV1,
  type DeploymentReadTransportV1,
} from '@happier-dev/deployments';
import type { DeploymentReceiptDetailV1, DeploymentStepV1 } from '@happier-dev/deployments/contracts/v1';
import {
  createDeploymentEnvironmentDetailV1,
  createDeploymentReceiptDetailV1,
  createDeploymentTargetLinkHeaderV1,
} from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
  createHappierNodeOutlet,
  HappierNodeOutletView,
  HappierRadioChoiceList,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';
import { DEPLOY_HOST_DOCKER_ITEM } from '@happier-dev/protocol/deployments/deployHostReadiness';
import {
  managedMachineActionEndpointPathV1,
} from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import {
  AccountPlanResponseV1Schema,
  SERVER_MONITOR_ADD_ON_PACK_SIZE,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import {
  DeploymentEnvironmentDraft,
  type DeploymentDraftFrame,
} from '@/components/projects/deployments/DeploymentEnvironmentDraft';
import {
  DeploymentFirstDeployCardView,
  deploymentFirstDeployFooter,
  type DeploymentFirstDeployFramedHead,
  type DeploymentFirstDeployPhase,
} from '@/components/projects/deployments/DeploymentFirstDeployCard';
import { DeploymentPartialProgress } from '@/components/projects/deployments/DeploymentPartialProgress';
import type { DeploymentCardRun } from '@/components/projects/deployments/DeploymentServingReceipt';
import { DeploymentWhereFooter } from '@/components/projects/deployments/DeploymentTargetPlans';
import type { DeploymentReadLogs } from '@/components/projects/deployments/useDeploymentStepLog';
import type { DeploymentRailpackPreparation } from '@/components/projects/deployments/DeploymentRailpackFields';
import { DEPLOYMENT_TARGET_PLAN_FIXTURES } from '@/dev/testkit/fixtures/deploymentTargetPlanFixtures';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { NewAppDeployResultFooter } from '@/components/projects/starters/NewAppDeployResultFooter';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { invalidateAccountPlan, refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { storage } from '@/sync/domains/state/storage';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import {
  createMachineFixture,
  createMachineMetadataFixture,
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

export type DeployFlowSceneId =
  | 'f-c1'
  | 'f-d1'
  | 'f-e1'
  | 'f-e1-compose'
  | 'f-e1-canceling'
  | 'f-e2-unknown'
  | 'f-e3'
  | 'f-e3-compose'
  | 'f-e6'
  | 'f-e7'
  | 'f-e9'
  | 'f-e9-refused'
  | 'f-e12'
  | 'f-e14'
  | 'f-e15'
  | 'f-e15-compose'
  | 'f-e16';

/** The scenes whose stop never reached the deploy card: they draw the refused hand-off instead. */
type RefusedSceneId = 'f-e9-refused' | 'f-e12';

const VALID_SCENES: ReadonlySet<string> = new Set<DeployFlowSceneId>([
  'f-c1',
  'f-d1',
  'f-e1',
  'f-e1-compose',
  'f-e1-canceling',
  'f-e2-unknown',
  'f-e3',
  'f-e3-compose',
  'f-e6',
  'f-e7',
  'f-e9',
  'f-e9-refused',
  'f-e12',
  'f-e14',
  'f-e15',
  'f-e15-compose',
  'f-e16',
]);

export function parseDeployFlowScene(raw: string | undefined): DeployFlowSceneId {
  return raw && VALID_SCENES.has(raw) ? (raw as DeployFlowSceneId) : 'f-c1';
}

const SERVER_ID = 'specimen';
const ACCOUNT_ID = 'account-owner';
const PROJECT_SOURCE_ID = 'source-storefront';
const ENVIRONMENT_ID = 'env-storefront-production';
const TARGET_LINK_ID = 'link-storefront-production';
const MACHINE_ID = 'machine-vps-ams';
const INSTALLATION_ID = 'install-vps-ams';
const SETUP_MACHINE_ID = 'machine-vps-1';
const SETUP_INSTALLATION_ID = 'install-vps-1';
const CARETAKER_MACHINE_ID = 'machine-maya-mbp';
const CARETAKER_INSTALLATION_ID = 'install-maya-mbp';
const COMMIT_SHA = 'b81e0d4a91f3c2e78b6a0415c9d2e8f1a7c3d5e2';
const COMMIT_SUBJECT = 'fix(api): retry the Stripe webhook once';
const SHOWN = Object.freeze({ mounted: true, visible: true, focused: true });
const NOOP = () => {};
const NOOP_DISPOSABLE = Object.freeze({ dispose: NOOP });

const RUN_LOG_LINES = [
  '10:08:15.02 #9 [web deps 2/3] RUN pnpm install --frozen-lockfile',
  '10:08:31.40 #9 Packages: +1,412',
  '10:08:44.18 #9 Done in 29.1s',
  '10:08:44.90 #12 [web build 3/3] RUN pnpm build',
  '10:08:45.10 next build · creating an optimized production build…',
  '10:09:02.17 ✓ Compiled successfully in 16.9s',
];

const VERCEL_LOG_LINES = [
  '10:08:52 Cloning github.com/fathom/storefront (Branch: main, Commit: b81e0d4)',
  '10:08:53 Running "vercel build"',
  '10:08:58 Installing dependencies… added 1412 packages in 12s',
  '10:09:11 Running "next build"',
  '10:09:24 Creating an optimized production build …',
];

const CANCELLED_LOG_LINES = [
  '10:09:44.10 Cancel requested by you',
  '10:09:44.80 Build stopped · nothing was rolled out',
];

const OFFLINE_LOG_LINES = [
  '10:10:02.40 rollout: stopping old web',
  '10:10:03.10 rollout: starting web (b81e0d4)',
  '10:10:04.00 connection to vps-ams lost',
];

const FAIL_LOG_LINES = [
  '10:44:51.00 web: waiting for health · attempt 12',
  '10:44:52.30 web: unhealthy · GET /healthz → 502 Bad Gateway',
  '10:44:52.37 Error: connect ECONNREFUSED 10.0.3.4:5432',
  '10:44:52.44 Health: database unreachable',
];

const PARTIAL_LOG_LINES = [
  '10:09:30 Type error: Property "sku" does not exist on type "CartItem".',
  '10:09:30   at app/cart/page.tsx:42:18',
  '10:09:31 Error: Command "next build" exited with 1',
];

type FirstDeploySceneConfig = Readonly<{
  platformTitle: string | null;
  builder: Readonly<{ name: string; machine: boolean }>;
  state: 'running' | 'cancelled' | 'failed' | 'succeeded' | 'outcome_unknown';
  steps: readonly DeploymentStepV1[];
  activeLogStepId: string;
  logLines: readonly string[];
  logLineStart?: number;
  liveUrl: string | null;
  pendingDomain?: boolean;
  durationMs: number;
  /** A Cancel the receipt already records, still on its way. */
  canceling?: boolean;
  /** A passed health check, the only thing that lets an app without an address say it answers. */
  healthy?: boolean;
  showDots: boolean;
}>;

const PULL_LOG_LINES = [
  '0a69011ed158: Pull complete',
  '3b257880febe: Pull complete',
  'c088b11f575c: Pull complete',
  'Digest: sha256:e123d49d13f666b842ae2b925bf30703910481c67c89edc0a6b41d8ff7b5d8f1',
  'Status: Downloaded newer image for python:3.13-slim',
];

/** A Compose app on a Machine: the four steps its executor records, the last of which needs a health check to apply. */
const composeSteps = (states: readonly DeploymentStepV1['state'][], durations: readonly (number | undefined)[]): readonly DeploymentStepV1[] =>
  ['Acquire images', 'Create containers', 'Start containers', 'Check health'].map((label, index) => ({
    id: `compose-${index + 1}`, label, state: states[index]!,
    ...(durations[index] === undefined ? {} : { durationMs: durations[index] }),
  }));

const COMPOSE_RUN: FirstDeploySceneConfig = {
  platformTitle: null,
  builder: { name: 'vps-ams', machine: true },
  state: 'running',
  steps: composeSteps(['running', 'pending', 'pending', 'pending'], [38_000]),
  activeLogStepId: 'compose-1',
  logLines: PULL_LOG_LINES,
  logLineStart: 14,
  liveUrl: null,
  durationMs: 38_000,
  showDots: true,
};

const FIRST_DEPLOY_SCENES: Record<
  Exclude<DeployFlowSceneId, 'f-c1' | 'f-d1' | RefusedSceneId>,
  FirstDeploySceneConfig
> = {
  'f-e1-compose': COMPOSE_RUN,
  'f-e1-canceling': { ...COMPOSE_RUN, canceling: true },
  'f-e2-unknown': { ...COMPOSE_RUN, state: 'outcome_unknown', steps: composeSteps(['succeeded', 'outcome_unknown', 'pending', 'pending'], [38_000]) },
  'f-e3-compose': { ...COMPOSE_RUN, state: 'cancelled', steps: composeSteps(['cancelled', 'pending', 'pending', 'pending'], [38_000]) },
  'f-e15-compose': { ...COMPOSE_RUN, state: 'succeeded', steps: composeSteps(['succeeded', 'succeeded', 'succeeded', 'skipped'], [19_000, 2_000, 3_000]) },
  'f-e1': {
    platformTitle: null,
    builder: { name: 'vps-ams', machine: true },
    state: 'running',
    steps: [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'running', durationMs: 41_000 },
      { id: 'migrate', label: 'Migrate', state: 'pending' },
      { id: 'rollout', label: 'Roll out', state: 'pending' },
      { id: 'route', label: 'Route', state: 'pending' },
    ],
    activeLogStepId: 'build',
    logLines: RUN_LOG_LINES,
    logLineStart: 4,
    liveUrl: null,
    durationMs: 41_000,
    showDots: true,
  },
  'f-e3': {
    platformTitle: null,
    builder: { name: 'vps-ams', machine: true },
    state: 'cancelled',
    steps: [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'cancelled', durationMs: 58_000 },
      { id: 'migrate', label: 'Migrate', state: 'pending' },
      { id: 'rollout', label: 'Roll out', state: 'pending' },
      { id: 'route', label: 'Route', state: 'pending' },
    ],
    activeLogStepId: 'build',
    logLines: CANCELLED_LOG_LINES,
    logLineStart: 9,
    liveUrl: null,
    durationMs: 62_000,
    showDots: true,
  },
  'f-e6': {
    platformTitle: null,
    builder: { name: 'vps-ams', machine: true },
    state: 'running',
    steps: [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'succeeded', durationMs: 62_000 },
      { id: 'migrate', label: 'Migrate', state: 'succeeded', durationMs: 6_000 },
      { id: 'rollout', label: 'Roll out', state: 'running', durationMs: 120_000 },
      { id: 'route', label: 'Route', state: 'pending' },
    ],
    activeLogStepId: 'rollout',
    logLines: OFFLINE_LOG_LINES,
    logLineStart: 21,
    liveUrl: null,
    durationMs: 192_000,
    showDots: true,
  },
  'f-e7': {
    platformTitle: 'Vercel',
    builder: { name: 'Vercel', machine: false },
    state: 'running',
    steps: [
      { id: 'push', label: 'Push', state: 'succeeded', durationMs: 6_000 },
      { id: 'build', label: 'Build on Vercel', state: 'running', durationMs: 32_000 },
      { id: 'promote', label: 'Promote', state: 'pending' },
      { id: 'route', label: 'Route', state: 'pending' },
    ],
    activeLogStepId: 'build',
    logLines: VERCEL_LOG_LINES,
    logLineStart: 11,
    liveUrl: null,
    durationMs: 38_000,
    showDots: true,
  },
  'f-e9': {
    platformTitle: null,
    builder: { name: 'vps-ams', machine: true },
    state: 'failed',
    steps: [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'succeeded', durationMs: 62_000 },
      { id: 'migrate', label: 'Migrate', state: 'succeeded', durationMs: 6_000 },
      { id: 'rollout', label: 'Roll out', state: 'failed', durationMs: 45_000 },
      { id: 'route', label: 'Route', state: 'pending' },
    ],
    activeLogStepId: 'rollout',
    logLines: FAIL_LOG_LINES,
    logLineStart: 9,
    liveUrl: null,
    durationMs: 117_000,
    showDots: true,
  },
  'f-e14': {
    platformTitle: 'Vercel',
    builder: { name: 'Vercel', machine: false },
    state: 'succeeded',
    steps: [
      { id: 'push', label: 'Push', state: 'succeeded', durationMs: 6_000 },
      { id: 'build', label: 'Build on Vercel', state: 'succeeded', durationMs: 92_000 },
      { id: 'promote', label: 'Promote', state: 'succeeded', durationMs: 12_000 },
      { id: 'route', label: 'Route', state: 'succeeded', durationMs: 10_000 },
    ],
    activeLogStepId: 'build',
    logLines: VERCEL_LOG_LINES,
    liveUrl: 'https://storefront-fathom.vercel.app',
    durationMs: 120_000,
    showDots: true,
  },
  'f-e15': {
    platformTitle: null,
    builder: { name: 'vps-ams', machine: true },
    state: 'succeeded',
    steps: [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'succeeded', durationMs: 156_000 },
      { id: 'migrate', label: 'Migrate', state: 'succeeded', durationMs: 8_000 },
      { id: 'rollout', label: 'Roll out', state: 'succeeded', durationMs: 10_000 },
      { id: 'route', label: 'Route', state: 'succeeded', durationMs: 2_000 },
    ],
    activeLogStepId: 'build',
    logLines: RUN_LOG_LINES,
    logLineStart: 4,
    liveUrl: null,
    durationMs: 180_000,
    healthy: true,
    showDots: true,
  },
  'f-e16': {
    platformTitle: 'Vercel',
    builder: { name: 'Vercel', machine: false },
    state: 'succeeded',
    steps: [
      { id: 'push', label: 'Push', state: 'succeeded', durationMs: 6_000 },
      { id: 'build', label: 'Build on Vercel', state: 'succeeded', durationMs: 92_000 },
      { id: 'promote', label: 'Promote', state: 'succeeded', durationMs: 12_000 },
      { id: 'route', label: 'Route', state: 'succeeded', durationMs: 10_000 },
    ],
    activeLogStepId: 'build',
    logLines: VERCEL_LOG_LINES,
    liveUrl: 'https://storefront-fathom.vercel.app',
    pendingDomain: true,
    durationMs: 120_000,
    showDots: true,
  },
};

function createSpecimenMachine(online: boolean, id = MACHINE_ID, installationId = INSTALLATION_ID, name = 'vps-ams') {
  const now = Date.now();
  return {
    id,
    seq: 1,
    createdAt: now - 86_400_000,
    updatedAt: now,
    active: online,
    activeAt: online ? now : now - 600_000,
    presenceProtocolVersion: 1 as const,
    installationId,
    metadata: {
      host: name,
      displayName: name,
      platform: 'linux',
      happyCliVersion: '0.3.0',
      happyHomeDir: '/home/happier',
      homeDir: '/home/happier',
      roles: { deployments: { enabled: true } },
    },
    metadataVersion: 1,
    daemonState: null,
    daemonStateVersion: 1,
  };
}

function useSpecimenMachineSeed(online: boolean, id = MACHINE_ID, installationId = INSTALLATION_ID, name = 'vps-ams') {
  React.useLayoutEffect(() => {
    const previous = storage.getState().machines;
    const machine = createSpecimenMachine(online, id, installationId, name);
    storage.setState((state) => ({
      machines: { ...state.machines, [id]: machine },
    }));
    void publishMachineInventoryForTest(
      { serverId: SERVER_ID, accountId: ACCOUNT_ID },
      [
        createMachineFixture({
          id,
          installationId,
          active: online,
          activeAt: machine.activeAt,
          presenceProtocolVersion: 1,
          metadata: {
            ...createMachineMetadataFixture(),
            host: name,
            displayName: name,
          },
        }),
      ],
    );
    return () => {
      storage.setState({ machines: previous });
    };
  }, [id, installationId, name, online]);
}

type DomainListItem = NonNullable<
  Awaited<ReturnType<NonNullable<DeploymentReadTransportV1['listDomains']>>> extends infer R
    ? R extends { ok: true; value: { items: readonly (infer T)[] } }
      ? T
      : never
    : never
>;

function createFirstDeployTransport(config: FirstDeploySceneConfig): DeploymentReadTransportV1 {
  const now = Date.now();
  const startedAtMs = now - config.durationMs;
  const settledAtMs = config.state === 'running' ? undefined : now;
  const deploymentId = 'deploy-storefront-1';
  const isPlatform = config.platformTitle !== null;

  const baseDetail = createDeploymentEnvironmentDetailV1();
  const targetLink = createDeploymentTargetLinkHeaderV1({
    id: TARGET_LINK_ID,
    environmentId: ENVIRONMENT_ID,
    activeDeploymentId: config.state === 'succeeded' ? deploymentId : undefined,
    ...(isPlatform
      ? {
          targetKind: 'provider' as const,
          source: {
            kind: 'plugin' as const,
            contribution: {
              pluginId: 'happier.deploy.vercel',
              localId: 'vercel-deploy',
            },
          },
          machines: [],
          members: [],
        }
      : {
          machines: [MACHINE_ID],
          members: [{ machineId: MACHINE_ID, installationId: INSTALLATION_ID, state: 'active' as const }],
        }),
  });

  const detail = createDeploymentEnvironmentDetailV1({
    environment: {
      ...baseDetail.environment,
      id: ENVIRONMENT_ID,
      serverId: SERVER_ID,
      projectSourceId: PROJECT_SOURCE_ID,
      runtimeTargetLinkId: TARGET_LINK_ID,
      protection: 'production',
      updatedAtMs: now,
    },
    content: {
      ...baseDetail.content,
      name: 'Production',
    },
    targetLinks: [{ targetLink, content: baseDetail.targetLinks[0]!.content }],
    ...(config.healthy ? { healthAggregate: { v: 1, environmentId: ENVIRONMENT_ID, targetLinkId: TARGET_LINK_ID, protection: 'production',
      status: 'up', n: 1, down: 0, degraded: 0, unknown: 0, members: [], affectedMachineIds: [], edgeUnreachable: false,
      authoritativeRecovery: false } } : {}),
  });

  const baseReceipt = createDeploymentReceiptDetailV1();
  const receiptHeader = createDeploymentReceiptHeaderV1({
    id: deploymentId,
    environmentId: ENVIRONMENT_ID,
    targetLinkId: TARGET_LINK_ID,
    state: config.state,
    requestedAtMs: startedAtMs - 1_000,
    startedAtMs,
    settledAtMs,
    ...(config.canceling ? { cancelRequestedAtMs: now } : {}),
  });
  if (!hasDeploymentReceiptContentV1(receiptHeader)) throw new Error('Expected a receipt with content');

  const stageLogEntry = {
    machineId: MACHINE_ID,
    installationId: INSTALLATION_ID,
    relativePath: '.happier/deploy.log' as const,
    steps: [{ ref: config.activeLogStepId, range: { start: 0, end: null } }],
  };

  const baseRepositoryIntent = baseReceipt.content.sourceIntent.kind === 'repository'
    ? baseReceipt.content.sourceIntent
    : undefined;

  const receiptContent: DeploymentReceiptDetailV1['content'] = isPlatform
    ? {
        sourceMethod: 'gitIntegration' as const,
        sourceIntent: {
          kind: 'repository' as const,
          projectSourceId: PROJECT_SOURCE_ID,
          sourceRevision: 1,
          sha: COMMIT_SHA,
        },
        commitSubject: COMMIT_SUBJECT,
        actor: { actorKind: 'person' as const, accountId: ACCOUNT_ID },
        machines: [] as [],
        images: [] as [],
        machineResults: [] as [],
        steps: [...config.steps],
        platform: {
          targetLinkRevision: 1,
          credentialPrincipal: {
            kind: 'account' as const,
            accountId: ACCOUNT_ID,
            purpose: {
              consumer: { pluginId: 'happier.deploy.vercel', localId: 'inspect' },
              purpose: 'deploy',
            },
            target: {
              kind: 'account' as const,
              account: {
                service: { pluginId: 'happier.deploy.vercel', localId: 'account' },
                accountId: 'fathom',
              },
            },
          },
          providerIdentity: {
            providerAccountId: 'fathom',
            providerResourceId: 'storefront',
            providerEnvironment: 'production',
          },
          providerEnvironment: {
            kind: 'native' as const,
            selection: { kind: 'production' as const },
          },
          stageLogs: [stageLogEntry],
          observation: {
            v: 1 as const,
            state: config.state === 'succeeded' ? ('succeeded' as const) : config.state === 'failed' ? ('failed' as const) : ('running' as const),
            observedAtMs: now,
            providerDeploymentId: 'dpl_b81e0d4',
            ...(config.liveUrl ? { urls: [config.liveUrl] } : {}),
          },
        },
      }
    : {
        ...baseReceipt.content,
        sourceIntent: {
          kind: 'repository' as const,
          projectSourceId: PROJECT_SOURCE_ID,
          sourceRevision: 1,
          sha: COMMIT_SHA,
          compose: baseRepositoryIntent?.compose ?? { path: 'compose.yaml', profiles: [], services: ['web'] },
        },
        commitSubject: COMMIT_SUBJECT,
        actor: { actorKind: 'person' as const, accountId: ACCOUNT_ID },
        steps: [...config.steps],
        machines: [MACHINE_ID],
        buildMachineId: MACHINE_ID,
        ownServer: {
          approvedInputBasis: {
            v: 1 as const,
            environmentId: ENVIRONMENT_ID,
            environmentRevision: 1,
            targetLinkId: TARGET_LINK_ID,
            targetLinkRevision: 1,
            sourceIntent: {
              kind: 'repository' as const,
              projectSourceId: PROJECT_SOURCE_ID,
              sourceRevision: 1,
              sha: COMMIT_SHA,
              compose: baseRepositoryIntent?.compose ?? { path: 'compose.yaml', profiles: [], services: ['web'] },
            },
            manifestFingerprint: 'specimen-manifest',
            configInputDigests: [],
            physicalProjectName: 'storefront',
            toolVersion: '2.40.1',
            services: ['web'],
            profiles: [],
            members: [{ machineId: MACHINE_ID, installationId: INSTALLATION_ID }],
            bindings: [],
            images: [],
            ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true },
          },
          stageLogs: [stageLogEntry],
        },
        machineResults: [
          {
            machineId: MACHINE_ID,
            installationId: INSTALLATION_ID,
            steps: [],
            actionOperationId: receiptHeader.actionOperationId,
            currentDeploymentId: deploymentId,
            activation: config.state === 'failed' ? ('failed' as const) : ('succeeded' as const),
            health: config.state === 'failed' ? ('unhealthy' as const) : ('healthy' as const),
          },
        ],
        ...(config.state === 'failed'
          ? {
              failure: {
                code: 'health_check_failed',
                phase: 'activate' as const,
              },
            }
          : {}),
      };

  const receiptDetail = createDeploymentReceiptDetailV1({
    deployment: receiptHeader,
    content: receiptContent,
  });

  const historyPage = projectDeploymentReceiptHistoryPageV1({ items: [receiptHeader], nextCursor: null }, [
    {
      artifactId: receiptHeader.contentArtifactId,
      header: createDeploymentReceiptArtifactHeaderV1('Deploy main', receiptDetail.content),
      revision: {
        headerVersion: receiptHeader.contentHeaderVersion,
        bodyVersion: receiptHeader.contentBodyVersion,
      },
      body: JSON.stringify(receiptDetail.content),
    },
  ]);

  const domains: DomainListItem[] = config.pendingDomain
    ? [
        {
          domain: {
            v: 1,
            id: 'domain-shop-fathom',
            environmentId: ENVIRONMENT_ID,
            targetLinkId: TARGET_LINK_ID,
            revision: 1,
            state: 'pending',
            contentArtifactId: 'domain-content-shop-fathom',
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
            createdByAccountId: ACCOUNT_ID,
            createdAtMs: now - 60_000,
            updatedAtMs: now,
            dnsHealth: {
              status: 'down',
              cause: {
                kind: 'dns',
                reason: 'dns_missing',
                observerMachineId: MACHINE_ID,
                vantage: 'sameMachine',
              },
              evidence: {
                v: 1,
                items: [
                  {
                    source: { kind: 'alert', label: 'DNS' },
                    author: { kind: 'process' },
                    text: 'DNS finite observation',
                  },
                ],
              },
            },
          },
          title: 'shop.fathom.dev',
          content: {
            hostname: 'shop.fathom.dev',
            target: { kind: 'provider' },
          },
        } as unknown as DomainListItem,
      ]
    : [];

  return {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    listHistory: async () => ({ ok: true, value: historyPage }),
    readReceipt: async () => ({ ok: true, value: { ...receiptDetail, cancellable: config.state === 'running' && !config.canceling } }),
    listDomains: async () => ({ ok: true, value: { items: domains, nextCursor: null } }),
  };
}

function createFixtureReadLogs(lines: readonly string[]): DeploymentReadLogs {
  return async (input) => ({
    ...input,
    ok: true,
    kind: input.kind,
    logs: {
      kind: 'page',
      page: {
        sourceRevision: 'specimen-log',
        text: lines.join('\n'),
        truncated: false,
        nextCursor: null,
      },
    },
  });
}

/** A fixture deploy has nothing to stop: the press is answered with a refusal, never left waiting. */
const cancelSpecimenDeploy: NonNullable<React.ComponentProps<typeof DeploymentFirstDeployCardView>['cancel']> =
  async () => ({ ok: false, error: 'deployment_cancel_too_late' });

/** A fixture address has no DNS to read: Check again is answered with a refusal, never left waiting. */
const verifySpecimenDomain: NonNullable<React.ComponentProps<typeof DeploymentFirstDeployCardView>['verifyDomain']> =
  async () => ({ ok: false, error: 'deployment_unavailable' });

const FOOTER_WORDS = {
  close: () => t('common.close'),
  done: () => t('common.done'),
  openEnvironment: () => t('projects.deployments.openEnvironment'),
  cancelDeploy: () => t('projects.deployments.receipt.cancelAnyway'),
  retry: () => t('projects.deployments.deployAgain'),
} as const;

function FirstDeploySceneModal(
  props: CustomModalInjectedProps & Readonly<{ scene: Exclude<DeployFlowSceneId, 'f-c1' | 'f-d1' | RefusedSceneId> }>,
) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const config = FIRST_DEPLOY_SCENES[props.scene];
  const { setChrome, onClose } = props;

  useSpecimenMachineSeed(props.scene !== 'f-e6');

  const controller = React.useMemo(
    () =>
      createDeploymentReadControllerV1({
        scope: { serverId: SERVER_ID, accountId: ACCOUNT_ID },
        transport: createFirstDeployTransport(config),
      }),
    [config],
  );
  React.useEffect(() => () => controller.retire(), [controller]);

  const readLogs = React.useMemo(() => createFixtureReadLogs(config.logLines), [config.logLines]);

  const runCaption = React.useMemo<DeploymentCardRun['caption']>(() => {
    if (props.scene === 'f-e6') {
      return {
        leading: <StatusDot color={theme.colors.text.tertiary} size={6} />,
        text: 'vps-ams isn’t answering. The deploy waits for it; what runs there keeps running.',
        trailing: (
          <Text variant="meta" style={{ color: theme.colors.text.tertiary }} testID="newApp.deploy.live.offlineSince">
            since 10:10
          </Text>
        ),
      };
    }
    if (props.scene === 'f-e7') {
      return {
        leading: <PluginMark title="Vercel" pluginId="happier.deploy.vercel" size="glyph" />,
        text: 'Pushed to Vercel. Vercel builds it on its side; each push to main deploys again.',
        trailing: (
          <TextLinkButton
            testID="newApp.deploy.live.openOnPlatform"
            label="Open on Vercel"
            onPress={NOOP}
          />
        ),
      };
    }
    return null;
  }, [props.scene, theme.colors.text.tertiary]);

  // The sheet's head is the card's own run heading, else the result over what went where, as Deploy an app says it.
  const [runHead, setRunHead] = React.useState<DeploymentFirstDeployFramedHead | null>(null);
  const [footerLogOutlet] = React.useState(createHappierNodeOutlet);
  const title = runHead?.title ?? t(config.state === 'succeeded' ? 'newApp.deploy.liveTitle' : 'newApp.deploy.liveDeploying', { name: 'storefront' });
  const subtitle = runHead?.lead ?? t('newApp.deploy.setupTitle', { name: 'Production', target: config.builder.name });

  // The footer is the sheet's own decision for each phase, so a scene never types its buttons.
  const [phase, setPhase] = React.useState<DeploymentFirstDeployPhase>('deploying');
  const ways = deploymentFirstDeployFooter(phase);
  const cancel = runHead?.cancel ?? null;

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: props.scene,
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      title,
      subtitle,
      ...(config.showDots
        ? {
            headerTop: (
              <WizardStepDots
                kind="flow"
                currentStepIndex={2}
                stepCount={3}
                complete
              />
            ),
          }
        : {}),
      footer: (
        <HappierNodeOutletView outlet={footerLogOutlet} render={lead => props.scene === 'f-e15' ? (
          <NewAppDeployResultFooter
            lead={lead}
            openEnvironment={{ testID: 'deploy-scene.secondary', onPress: onClose }}
            done={{ testID: 'deploy-scene.primary', onPress: onClose }}
          />
        ) : (
          <ModalCardFooterActions lead={lead} note={phase !== 'deploying' ? null : cancel?.busy ? t('newApp.cancelingNote') : t('newApp.keepsGoing')}>
            <RoundButton
              testID="deploy-scene.secondary"
              display="secondary"
              title={FOOTER_WORDS[ways.secondary]()}
              {...(ways.secondary === 'cancelDeploy' ? { loading: cancel?.busy ?? false, disabled: !cancel || cancel.busy || cancel.disabled } : {})}
              onPress={() => { if (ways.secondary === 'cancelDeploy') cancel?.press(); else onClose(); }}
            />
            <RoundButton testID="deploy-scene.primary" title={FOOTER_WORDS[ways.primary]()} onPress={onClose} />
          </ModalCardFooterActions>
        )} />
      ),
    });
  }, [cancel, footerLogOutlet, onClose, phase, props.scene, setChrome, subtitle, title, ways.primary, ways.secondary, config]);

  return (
    <CorePluginUiPresentationScope>
      {/* The card in the same bare section the Deploy an app sheet gives it, so its lines stand on the same edge. */}
      <ItemList>
      <ItemGroup surface="none" header="none">
        <DeploymentFirstDeployCardView
          serverId={SERVER_ID}
          environmentId={ENVIRONMENT_ID}
          accountId={ACCOUNT_ID}
          phone={phone}
          platformTitle={config.platformTitle}
          framedInModal
          footerLogOutlet={footerLogOutlet}
          subject={{
            appName: 'storefront',
            builder: config.builder,
            what: 'main',
            environmentTitle: 'Production',
          }}
          controller={controller}
          demand={SHOWN}
          readLogs={readLogs}
          logLineStart={config.logLineStart}
          runCaption={runCaption}
          onOpenEnvironment={onClose}
          onPhase={setPhase}
          onFramedHead={setRunHead}
          cancel={cancelSpecimenDeploy}
          verifyDomain={verifySpecimenDomain}
          onAddAddress={onClose}
        />
      </ItemGroup>
      </ItemList>
    </CorePluginUiPresentationScope>
  );
}

/** A Deploy refused before it had a receipt: the title names the stop and the line its way out, over the saved Environment. */
function RefusedSceneModal(props: CustomModalInjectedProps) {
  const { setChrome, onClose } = props;
  React.useEffect(() => {
    setChrome?.({
      kind: 'card', header: 'question', screenKey: 'f-e9-refused', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
      title: t('projects.deployments.receipt.couldntDeployApp', { app: 'storefront' }),
      subtitle: t('newApp.deploy.setupTitle', { name: 'Production', target: 'vps-ams' }),
      headerTop: <WizardStepDots kind="flow" currentStepIndex={2} stepCount={3} complete />,
      back: { testID: 'deploy-scene.back', title: t('common.back'), onPress: onClose },
      footer: (
        <ModalCardFooterActions>
          <RoundButton testID="deploy-scene.primary" title={t('projects.deployments.openEnvironment')} onPress={onClose} />
        </ModalCardFooterActions>
      ),
    });
  }, [onClose, setChrome]);
  return (
    <CorePluginUiPresentationScope>
      <ItemList>
        <ItemGroup surface="none" header="none">
          <DeploymentPartialProgress testID="deploy-scene.refused" framedInModal environmentTitle="Production"
            progress={{ kind: 'partial', phase: 'deploy', environmentId: ENVIRONMENT_ID, savedSecrets: [], errorCode: 'docker_buildx_not_installed' }}
            // The executing Machine's own refusal of a build without Buildx.
            failure={{ errorCode: 'docker_buildx_not_installed', error: 'docker_buildx_not_installed',
              details: { kind: 'systemToolUnavailable', toolId: 'docker-buildx', remedy: 'install_docker_buildx_plugin_on_machine' } }} />
        </ItemGroup>
      </ItemList>
    </CorePluginUiPresentationScope>
  );
}

function PartialSceneModal(props: CustomModalInjectedProps) {
  const gutterPx = useFlowSheetGutterPx();
  const { setChrome, onClose } = props;

  const steps = React.useMemo<readonly DeploymentStepV1[]>(
    () => [
      { id: 'push', label: 'Push', state: 'succeeded', durationMs: 6_000 },
      { id: 'build', label: 'Build on Vercel', state: 'failed', durationMs: 41_000 },
      { id: 'promote', label: 'Promote', state: 'pending' },
      { id: 'route', label: 'Route', state: 'pending' },
    ],
    [],
  );

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: 'f-e12',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      title: 'Couldn’t deploy storefront',
      subtitle: 'Vercel created the project, but its first build failed. storefront is saved.',
      headerTop: (
        <WizardStepDots
          kind="flow"
          currentStepIndex={2}
          stepCount={3}
          complete
        />
      ),
      footer: (
        <ModalCardFooterActions note="Fix the build, then Deploy again on the environment">
          <RoundButton testID="deploy-scene.secondary" size="small" display="secondary" title="Close" onPress={onClose} />
          <RoundButton testID="deploy-scene.primary" title="Open environment" onPress={onClose} />
        </ModalCardFooterActions>
      ),
    });
  }, [onClose, setChrome]);

  return (
    <CorePluginUiPresentationScope>
      <View style={{ paddingHorizontal: gutterPx, paddingBottom: 0 }}>
        <DeploymentPartialProgress
          testID="deploy-scene.partial"
          framedInModal
          progress={{
            kind: 'partial',
            phase: 'deploy',
            environmentId: ENVIRONMENT_ID,
            savedSecrets: [],
            errorCode: 'deployment_failed',
          }}
          failure={{
            errorCode: 'deployment_failed',
            error: 'Command "next build" exited with 1',
          }}
          appName="storefront"
          environmentTitle="Production"
          platformTitle="Vercel"
          steps={steps}
          logLines={PARTIAL_LOG_LINES}
          logLineStart={31}
          partialFacts={{
            createdOnPlatform: 'storefront',
            savedInHappier: 'Production',
            staysUntil: 'you remove it',
          }}
          onClose={onClose}
          onOpenEnvironment={onClose}
        />
      </View>
    </CorePluginUiPresentationScope>
  );
}

function createSetupAlwaysOnPlanFixture() {
  const proPlan = HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans.find((plan) => plan.id === 'pro')!;
  const proMonthlyPrice = proPlan.prices.find((price) => price.interval === 'month')!;
  const extraManagedServer = HAPPIER_CLOUD_PLANS_CATALOG_V1.addOns.extraManagedServer;
  const includedManagedServers = proPlan.limits.includedManagedServers ?? 0;
  const includedServerMonitors = proPlan.limits.includedServerMonitors ?? 0;
  const currency = proMonthlyPrice.currency.toUpperCase();
  return AccountPlanResponseV1Schema.parse({
    plan: {
      id: proPlan.id,
      name: proPlan.name,
      via: 'account',
      source: 'polar',
      endsAt: null,
      renews: true,
      graceEndsAt: null,
      overdue: false,
    },
    limits: {
      ...proPlan.limits,
      managedServers: includedManagedServers,
      serverMonitors: includedServerMonitors,
    },
    usage: {
      pinnedSessions: 0,
      artifactStorageBytes: 0,
      managedServers: includedManagedServers,
      serverMonitors: 0,
    },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
    offers: {
      baseLimits: { ...HAPPIER_CLOUD_PLANS_CATALOG_V1.free.limits },
      graceDays: HAPPIER_CLOUD_PLANS_CATALOG_V1.config.graceDays,
      plans: [...HAPPIER_CLOUD_PLANS_CATALOG_V1.config.plans],
      teams: null,
      supporter: null,
      portalUrl: null,
      alwaysOn: {
        homeKind: 'cloud',
        homeName: 'Happier Cloud',
        alwaysOn: {
          status: 'active',
          planId: proPlan.id,
          monthlyPriceCents: proMonthlyPrice.amountMinor,
          currency,
        },
        managedServers: {
          active: includedManagedServers,
          included: includedManagedServers,
          addOnUnits: 0,
          unitPriceCents: extraManagedServer.amountMinor,
          enrolledMachines: [],
        },
        serverMonitors: {
          active: 0,
          included: includedServerMonitors,
          addOnUnits: 0,
          addOnPackSize: SERVER_MONITOR_ADD_ON_PACK_SIZE,
          packPriceCents: null,
        },
      },
    },
  });
}

function createSetupManagedMachineFixture(homeId: string, accountId: string, machineId: string) {
  const provider = { pluginId: 'happier.machine.hetzner', localId: 'hetzner-cloud' };
  const launch = { provider, schemaVersion: 1, name: 'vps-1', choices: {}, credentials: [] };
  return ManagedMachineV1Schema.parse({
    id: 'managed-vps-1',
    homeId,
    custodianAccountId: accountId,
    launch,
    allocation: 'bound',
    creationState: 'active',
    desired: 'start',
    desiredWhen: 'now',
    intentRevision: 1,
    enrolledMachineId: machineId,
    resource: {
      contributionRef: provider,
      schemaVersion: 1,
      value: { name: 'vps-1', createdAt: 1_000, managedId: 'managed-vps-1' },
    },
    retention: { kind: 'unused', afterMs: 86_400_000, effect: 'stop' },
    wakeOnAcceptedMessage: false,
    observation: { observedAt: Date.now(), availability: 'present', power: 'running', storage: 'retained' },
  });
}

type ActiveSetupBoundary = {
  refCount: number;
  serverId: string;
  dispose: () => void;
  ready: Promise<string>;
};
let activeSetupBoundary: ActiveSetupBoundary | null = null;

function retainSetupSceneBoundary(serverId: string, serverUrl: string | null | undefined, initialAccountId: string): {
  ready: Promise<string>;
  release: () => void;
} {
  if (activeSetupBoundary && activeSetupBoundary.serverId === serverId) {
    activeSetupBoundary.refCount += 1;
    const shared = activeSetupBoundary;
    return {
      ready: shared.ready,
      release: () => {
        shared.refCount -= 1;
        if (shared.refCount <= 0 && activeSetupBoundary === shared) {
          activeSetupBoundary = null;
          shared.dispose();
        }
      },
    };
  }

  let active = true;
  const previousMachines = storage.getState().machines;
  const homeId = getServerProfileById(serverId)?.serverIdentityId ?? serverId;
  const endpointUrl = serverUrl || 'https://specimen.happier.dev';
  const homeOrigin = new URL(endpointUrl).origin;
  const managedListPath = managedMachineActionEndpointPathV1('machines.managed.list');
  const planBody = createSetupAlwaysOnPlanFixture();

  let currentManagedMachine = createSetupManagedMachineFixture(homeId, initialAccountId, SETUP_MACHINE_ID);
  type AccountEncryption = Awaited<ReturnType<Awaited<ReturnType<typeof captureLazyActionAccountContext>>['resolveAccountEncryption']>>['encryption'];
  const buildMachineFixtures = (targetHomeId: string, managedId: string) => {
    const now = Date.now();
    const vpsFixture = createMachineFixture({
      id: SETUP_MACHINE_ID,
      installationId: SETUP_INSTALLATION_ID,
      managedMachineRef: { homeId: targetHomeId, managedId },
      active: true,
      activeAt: now,
      presenceProtocolVersion: 1,
      metadata: {
        ...createMachineMetadataFixture(),
        host: 'vps-1',
        displayName: 'vps-1',
        platform: 'linux',
      },
    });
    const mayaFixture = createMachineFixture({
      id: CARETAKER_MACHINE_ID,
      installationId: CARETAKER_INSTALLATION_ID,
      active: true,
      activeAt: now,
      presenceProtocolVersion: 1,
      metadata: {
        ...createMachineMetadataFixture(),
        host: 'maya-mbp',
        displayName: 'maya-mbp',
        platform: 'darwin',
      },
    });
    return { vpsFixture, mayaFixture };
  };
  const buildMachineRows = async (
    targetAccountId: string,
    targetHomeId: string,
    managedId: string,
    encryption: AccountEncryption,
  ) => {
    const { vpsFixture, mayaFixture } = buildMachineFixtures(targetHomeId, managedId);
    const codec = encryption ? await encryption.openEncryption(null) : null;
    const encodeRow = async (id: string, machine: typeof vpsFixture) => {
      const plainRow = createPlainMachineRowFixture({ id, accountId: targetAccountId, machine });
      if (!codec) return plainRow;
      return {
        ...plainRow,
        metadata: encodeBase64((await codec.encrypt([machine.metadata]))[0]!, 'base64'),
        dataEncryptionKey: null,
        access: {
          custodian: { accountId: targetAccountId, displayName: 'Test Account' },
          role: 'manage' as const,
          resourceMode: 'e2ee' as const,
          accessState: 'ready' as const,
        },
      };
    };
    return {
      vpsFixture,
      mayaFixture,
      rows: [
        await encodeRow(SETUP_MACHINE_ID, vpsFixture),
        await encodeRow(CARETAKER_MACHINE_ID, mayaFixture),
      ],
    };
  };
  const initialFixtures = buildMachineFixtures(homeId, currentManagedMachine.id);
  let currentMachines: Awaited<ReturnType<typeof buildMachineRows>> = {
    ...initialFixtures,
    rows: [
      createPlainMachineRowFixture({ id: SETUP_MACHINE_ID, accountId: initialAccountId, machine: initialFixtures.vpsFixture }),
      createPlainMachineRowFixture({ id: CARETAKER_MACHINE_ID, accountId: initialAccountId, machine: initialFixtures.mayaFixture }),
    ],
  };
  let setupPlanBoundary: Awaited<ReturnType<typeof createExternalActionAccountHttpBoundary>> | null = null;
  let resolveRowsReady: () => void = () => {};
  const rowsReady = new Promise<void>((resolve) => {
    resolveRowsReady = resolve;
  });

  const disposeFetchOverlay = pushRuntimeFetchOverlay((nextFetch) => async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, endpointUrl);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const targetsHome = url.origin === homeOrigin || url.pathname.startsWith('/v1/');
    if (url.pathname.endsWith('/v1/account/plan') && method === 'GET') {
      return new Response(JSON.stringify(planBody), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.pathname.endsWith(managedListPath) && method === 'POST') {
      return new Response(JSON.stringify({ machines: [currentManagedMachine] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.pathname.endsWith('/v1/machines') && method === 'GET') {
      await rowsReady;
      return new Response(JSON.stringify(currentMachines.rows), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.pathname.endsWith('/v1/machines/read-batch') && method === 'POST') {
      await rowsReady;
      const readById = (id: string) => {
        if (id === SETUP_MACHINE_ID) return setupPlanBoundary?.machine ?? currentMachines.rows[0] ?? null;
        if (id === CARETAKER_MACHINE_ID) return currentMachines.rows[1] ?? null;
        return null;
      };
      return createMachineReadBatchResponseFixture(init?.body, readById);
    }
    if (url.pathname.endsWith(`/v1/machines/${encodeURIComponent(CARETAKER_MACHINE_ID)}`) && method === 'GET') {
      await rowsReady;
      return new Response(JSON.stringify({ machine: currentMachines.rows[1] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (setupPlanBoundary) {
      const handled = await setupPlanBoundary.handle(url, init);
      if (handled) return handled;
    }
    // Fail closed for any unhandled Home mutation (e.g. POST /v1/machines/*/content-key/transition):
    // a /dev specimen must never write to the real Home (DEPLOY-R8-ACCEPT-1206 fix 1).
    if (targetsHome && (method !== 'GET' && method !== 'HEAD')) {
      return new Response(JSON.stringify({ error: 'specimen_boundary_blocked' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return nextFetch(input, init);
  });

  // Invalidate any pre-existing empty fleet inventory cached by the app shell before this route mounted.
  publishHomeAccountChange(serverId, undefined, { managedMachineInventoryAffect: true });

  const ready = (async (): Promise<string> => {
    let encryption: AccountEncryption = null;
    let nextAccountId = initialAccountId;
    let resolvedHomeId = homeId;
    let resolvedEndpointUrl = endpointUrl;
    try {
      const account = await captureLazyActionAccountContext(serverId);
      try {
        const enc = await account.resolveAccountEncryption();
        encryption = enc.encryption;
        nextAccountId = account.accountId || nextAccountId;
        resolvedHomeId = account.serverIdentityId || resolvedHomeId;
        resolvedEndpointUrl = account.endpointUrl || resolvedEndpointUrl;
      } finally {
        account.dispose();
      }
    } catch {
      // Unauthenticated specimen mount: keep plaintext boundary.
    }
    if (!active) {
      resolveRowsReady();
      return nextAccountId;
    }

    currentManagedMachine = createSetupManagedMachineFixture(resolvedHomeId, nextAccountId, SETUP_MACHINE_ID);
    currentMachines = await buildMachineRows(nextAccountId, resolvedHomeId, currentManagedMachine.id, encryption);
    setupPlanBoundary = await createExternalActionAccountHttpBoundary({
      serverUrl: resolvedEndpointUrl,
      serverIdentityId: resolvedHomeId,
      accountId: nextAccountId,
      machineId: SETUP_MACHINE_ID,
      installationId: SETUP_INSTALLATION_ID,
      actionId: 'machines.setup.plan',
      tokenEpoch: 0,
      requesterInvocation: 'none',
      ...(encryption ? { encryption } : {}),
      execute: () => ({
        targets: [
          {
            homeId: resolvedHomeId,
            machineId: SETUP_MACHINE_ID,
            plan: {
              desiredRevision: 0,
              sources: [{ kind: 'direct', setup: { items: [DEPLOY_HOST_DOCKER_ITEM] } }],
              exclusions: [],
              support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
            },
          },
        ],
        review: {
          machineId: SETUP_MACHINE_ID,
          machines: [{ machineId: SETUP_MACHINE_ID, online: true }],
        },
      }),
    });
    // Ensure boundary's machine row carries vps-1 (linux) metadata in the Account's encryption mode,
    // plus presenceProtocolVersion: 1 so it stays online past the 60s grace window.
    setupPlanBoundary.machine.metadata = currentMachines.rows[0]!.metadata;
    setupPlanBoundary.machine.dataEncryptionKey = currentMachines.rows[0]!.dataEncryptionKey;
    setupPlanBoundary.machine.access = currentMachines.rows[0]!.access;
    setupPlanBoundary.machine.managedMachineRef = currentMachines.rows[0]!.managedMachineRef;
    setupPlanBoundary.machine.presenceProtocolVersion = 1;
    resolveRowsReady();
    if (!active) return nextAccountId;

    await publishMachineInventoryForTest(
      { serverId, accountId: nextAccountId },
      [currentMachines.vpsFixture, currentMachines.mayaFixture],
    );
    publishHomeAccountChange(serverId, undefined, { managedMachineInventoryAffect: true });
    invalidateAccountPlan(serverId);
    await refreshAccountPlan().catch(() => {});
    return nextAccountId;
  })();

  const entry: ActiveSetupBoundary = {
    refCount: 1,
    serverId,
    ready,
    dispose: () => {
      active = false;
      resolveRowsReady?.();
      disposeFetchOverlay();
      publishHomeAccountChange(serverId, undefined, { managedMachineInventoryAffect: true });
      invalidateAccountPlan(serverId);
      storage.setState({ machines: previousMachines });
    },
  };
  activeSetupBoundary = entry;
  return {
    ready,
    release: () => {
      entry.refCount -= 1;
      if (entry.refCount <= 0 && activeSetupBoundary === entry) {
        activeSetupBoundary = null;
        entry.dispose();
      }
    },
  };
}

/**
 * Installs the f-d1 specimen read boundary synchronously before Modal.show or child effects fire,
 * so POST /v1/machines/managed/actions/list and GET /v1/account/plan never escape to the real network.
 */
export function useSetupSceneBoundary(enabled: boolean): Readonly<{ ready: boolean; accountId: string; serverId: string }> {
  const activeServer = useActiveServerSnapshot();
  const serverId = activeServer.serverId || SERVER_ID;
  const initialAccountId = React.useMemo(
    () => storage.getState().profileScope?.accountId || ACCOUNT_ID,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [serverId],
  );
  const [ready, setReady] = React.useState(false);
  const [resolvedAccountId, setResolvedAccountId] = React.useState(initialAccountId);

  React.useLayoutEffect(() => {
    if (!enabled) {
      setReady(false);
      return;
    }
    let mounted = true;
    setReady(false);
    const lease = retainSetupSceneBoundary(serverId, activeServer.serverUrl, initialAccountId);
    void lease.ready
      .then((nextAccountId) => {
        if (mounted) setResolvedAccountId(nextAccountId);
      })
      .finally(() => {
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
      lease.release();
    };
  }, [activeServer.serverUrl, enabled, initialAccountId, serverId]);

  return { ready, accountId: resolvedAccountId, serverId };
}

function SetupSceneModal(props: CustomModalInjectedProps) {
  const phone = useDeviceType() === 'phone';
  const { setChrome, onClose } = props;
  const [frame, setFrame] = React.useState<DeploymentDraftFrame | null>(null);
  const advancedRef = React.useRef(false);
  const { ready: boundaryReady, accountId: resolvedAccountId, serverId } = useSetupSceneBoundary(true);

  const lifetime = React.useMemo<ServerAccountScopeLifetime>(
    () => ({
      scope: { serverId, accountId: resolvedAccountId },
      isCurrent: () => true,
      onRetire: () => NOOP_DISPOSABLE,
    }),
    [resolvedAccountId, serverId],
  );

  const prepareRailpack = React.useMemo<DeploymentRailpackPreparation>(
    () => ({
      scope: { serverId: SERVER_ID, accountId: ACCOUNT_ID },
      recognized: {
        status: 'ready',
        facts: {
          rootFiles: { dockerfile: 'absent', compose: 'absent' },
          environmentExample: 'absent',
          healthPath: '/healthz',
          partial: false,
          applications: [
            {
              file: 'package.json',
              framework: 'Next.js 15',
              runtime: { name: 'node', version: '22' },
              build: null,
              start: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'start' },
              port: 3000,
            },
          ],
        },
      },
    }),
    [],
  );

  const handleFrame = React.useCallback((next: DeploymentDraftFrame) => {
    setFrame(next);
    if (!advancedRef.current && next.step === 'where' && !next.primary.disabled) {
      advancedRef.current = true;
      next.press();
    }
  }, []);

  const stepsHost = React.useMemo(
    () => ({ onFrame: handleFrame, onExit: onClose }),
    [handleFrame, onClose],
  );

  React.useEffect(() => {
    const headingTitle = frame?.runsOn?.heading ?? 'How should it build?';
    const headingLead = frame?.runsOn?.lead ?? 'Set from what Railpack found. Change what you need.';
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: 'f-d1',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      back: { title: 'Back', onPress: () => frame?.back() ?? onClose(), testID: 'deploy-scene.back' },
      title: headingTitle,
      subtitle: headingLead,
      headerTop: (
        <WizardStepDots
          kind="flow"
          currentStepIndex={2}
          stepCount={3}
        />
      ),
      footer: (
        <ModalCardFooterActions note={frame?.waitingFor ?? 'Deploys main on vps-1 · free'}>
          <RoundButton
            testID={frame?.primary.testID ?? 'deploy-scene.primary'}
            title={frame?.primary.title ?? 'Deploy'}
            disabled={frame?.primary.disabled ?? false}
            loading={frame?.primary.loading ?? false}
            onPress={() => frame?.press()}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [frame, onClose, setChrome]);

  const specimenSource = React.useMemo(
    () => ({
      id: PROJECT_SOURCE_ID,
      revision: 1,
      name: 'storefront',
      owner: { kind: 'account' as const, accountId: ACCOUNT_ID },
      audience: [],
      createdByAccountId: ACCOUNT_ID,
      repository: {
        provider: {
          id: 'github',
          kind: 'github' as const,
          displayName: 'GitHub',
          baseUrl: 'https://github.com',
        },
        repository: {
          nameWithOwner: 'fathom/storefront',
          cloneUrl: 'https://github.com/fathom/storefront.git',
        },
        protocol: 'https' as const,
      },
      defaultRef: 'main',
    }),
    [],
  );

  const specimenActions = React.useMemo<
    NonNullable<React.ComponentProps<typeof DeploymentEnvironmentDraft>['actions']>
  >(
    () => ({
      prepareCreate: async (input) => ({
        input: { ...input, serverId: SERVER_ID, requestKey: 'specimen' },
        review: null,
        run: async () => { throw new Error('specimen_noop'); },
      }),
      checkPlatformTarget: async () => { throw new Error('specimen_noop'); },
      inspectPlatformTarget: async () => ({ ok: false as const, code: 'specimen_noop' }),
      link: async () => { throw new Error('specimen_noop'); },
      setBindings: async () => { throw new Error('specimen_noop'); },
    }),
    [],
  );

  if (!boundaryReady) return null;

  return (
    <CorePluginUiPresentationScope>
      <ItemList>
      <DeploymentEnvironmentDraft
        lifetime={lifetime}
        sourceId={PROJECT_SOURCE_ID}
        source={specimenSource}
        initialStep="configure"
        phone={phone}
        actions={specimenActions}
        initialMachineId={SETUP_MACHINE_ID}
        prepareRailpack={prepareRailpack}
        steps={stepsHost}
        onApprovalRequested={NOOP}
        onSaved={NOOP}
        onDiscard={onClose}
      />
      </ItemList>
    </CorePluginUiPresentationScope>
  );
}

function WhereSceneModal(props: CustomModalInjectedProps) {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const [selectedTarget, setSelectedTarget] = React.useState<string>('own-server');
  const { setChrome, onClose } = props;

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: 'f-c1',
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      back: { title: 'Back', onPress: onClose, testID: 'deploy-scene.back' },
      title: 'Where should storefront run?',
      subtitle: 'You can move it later.',
      headerTop: (
        <WizardStepDots
          kind="flow"
          currentStepIndex={1}
          stepCount={3}
        />
      ),
      footer: (
        <ModalCardFooterActions note="Nothing is created yet">
          <RoundButton testID="deploy-scene.primary" title="Continue" onPress={onClose} />
        </ModalCardFooterActions>
      ),
    });
  }, [onClose, setChrome]);

  const options = React.useMemo<readonly HappierRadioChoiceOption<string>[]>(
    () => [
      {
        id: 'own-server',
        title: 'A machine you have',
        tag: 'Last used',
        description: 'vps-1, vps-ams, build-box · deploys are free',
        leading: <Icon name="hard-drives" size={16} color={theme.colors.text.secondary} />,
        ...(selectedTarget === 'own-server'
          ? {
              detail: (
                <View style={styles.machineField} testID="deploy-scene.where.machineField">
                  <Text variant="label" style={styles.machineFieldLabel}>
                    Machine
                  </Text>
                  <View style={styles.machineSelect}>
                    <View style={styles.machineSelectLeft}>
                      <PluginMark title="Hetzner" pluginId="happier.machine.hetzner" size="glyph" />
                      <Text variant="body" style={styles.machineSelectName}>
                        vps-1
                      </Text>
                    </View>
                    <View style={styles.machineSelectRight}>
                      <StatusDot color={theme.colors.state.success.foreground} size={6} />
                      <Text variant="meta" style={styles.machineSelectStatus}>
                        Online
                      </Text>
                      <Icon name="caret-down" size={12} color={theme.colors.text.tertiary} />
                    </View>
                  </View>
                </View>
              ),
            }
          : {}),
      },
      {
        id: 'new-server',
        title: 'A new server',
        description: 'Created on your Hetzner or DigitalOcean account',
        leading: <Icon name="plus" size={16} color={theme.colors.text.secondary} />,
      },
      {
        id: 'connect-server',
        title: 'Your own server',
        description: 'Connect one with an install command · free',
        leading: <Icon name="laptop" size={16} color={theme.colors.text.secondary} />,
      },
      {
        id: 'vercel',
        title: 'Vercel',
        description: 'fathom · Hobby plan',
        leading: <PluginMark title="Vercel" pluginId="happier.deploy.vercel" size="glyph" />,
      },
      {
        id: 'cloudflare',
        title: 'Cloudflare Workers',
        description: 'fathom · Free plan',
        leading: <PluginMark title="Cloudflare Workers" pluginId="happier.deploy.cloudflare" size="glyph" />,
      },
      {
        id: 'railway',
        title: 'Railway',
        description: 'fathom · Hobby plan',
        leading: <PluginMark title="Railway" pluginId="happier.deploy.railway" size="glyph" />,
      },
    ],
    [selectedTarget, theme.colors.state.success.foreground, theme.colors.text.secondary, theme.colors.text.tertiary],
  );

  // The body is the wizard's own list (NewAppScreen's `newApp.body`), so it stands on the flow sheet's gutter.
  return (
    <CorePluginUiPresentationScope>
      <ItemList>
      <ItemGroup surface="none" header="none">
        <BareSectionContent>
          <HappierRadioChoiceList<string>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel="Where should storefront run?"
            testIDPrefix="deploy-scene.where.target"
            options={options}
            value={selectedTarget}
            onChange={setSelectedTarget}
          />
        </BareSectionContent>
      </ItemGroup>
      <ItemGroup surface="none" header="none">
        <BareSectionContent>
          <DeploymentWhereFooter testID="deploy-scene.where" places={DEPLOYMENT_TARGET_PLAN_FIXTURES} onMorePlatforms={NOOP} />
        </BareSectionContent>
      </ItemGroup>
      </ItemList>
    </CorePluginUiPresentationScope>
  );
}

export function DeployFlowSceneModal(
  props: CustomModalInjectedProps & Readonly<{ scene: DeployFlowSceneId }>,
) {
  if (props.scene === 'f-c1') return <WhereSceneModal {...props} />;
  if (props.scene === 'f-d1') return <SetupSceneModal {...props} />;
  if (props.scene === 'f-e12') return <PartialSceneModal {...props} />;
  if (props.scene === 'f-e9-refused') return <RefusedSceneModal {...props} />;
  return <FirstDeploySceneModal {...props} scene={props.scene} />;
}

const styles = StyleSheet.create((theme) => ({
  // f-c1 follow-up geometry: Meta -> label 18 px (no extra top margin inside choiceRowStyles.detail), label -> field 9 px (s4), field 32 px tall.
  machineField: { gap: theme.space.s4, marginTop: 0 },
  machineFieldLabel: { color: theme.colors.text.primary },
  machineSelect: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    height: 32,
    borderWidth: 1,
    borderColor: theme.colors.border.subtle,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.space.s12,
    paddingVertical: 0,
    backgroundColor: theme.colors.surface.base,
  },
  machineSelectLeft: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flex: 1, minWidth: 0 },
  machineSelectName: { color: theme.colors.text.primary },
  machineSelectRight: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, flexShrink: 0 },
  machineSelectStatus: { color: theme.colors.text.secondary },
}));
