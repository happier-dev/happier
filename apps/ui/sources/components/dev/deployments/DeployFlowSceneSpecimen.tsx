import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  createDeploymentReadControllerV1,
  type DeploymentReadTransportV1,
} from '@happier-dev/deployments';
import type {
  DeploymentEnvironmentDetailV1,
  DeploymentStepV1,
} from '@happier-dev/deployments/contracts/v1';
import {
  createDeploymentEnvironmentHeaderV1,
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/deployment-protocol/testing/v1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import {
  DeploymentEnvironmentDraft,
  type DeploymentDraftFrame,
} from '@/components/projects/deployments/DeploymentEnvironmentDraft';
import {
  DeploymentFirstDeployCardView,
  type DeploymentFirstDeployPhase,
} from '@/components/projects/deployments/DeploymentFirstDeployCard';
import { DeploymentPartialProgress } from '@/components/projects/deployments/DeploymentPartialProgress';
import type { DeploymentCardRun } from '@/components/projects/deployments/DeploymentServingReceipt';
import type { DeploymentReadLogs } from '@/components/projects/deployments/useDeploymentStepLog';
import type { DeploymentRailpackPreparation } from '@/components/projects/deployments/DeploymentRailpackFields';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';

import { DeployWhereSpecimen } from './DeployWhereSpecimen';

export type DeployFlowSceneId =
  | 'f-c1'
  | 'f-d1'
  | 'f-e1'
  | 'f-e3'
  | 'f-e6'
  | 'f-e7'
  | 'f-e9'
  | 'f-e12'
  | 'f-e14'
  | 'f-e15'
  | 'f-e16';

const VALID_SCENES: ReadonlySet<string> = new Set<DeployFlowSceneId>([
  'f-c1',
  'f-d1',
  'f-e1',
  'f-e3',
  'f-e6',
  'f-e7',
  'f-e9',
  'f-e12',
  'f-e14',
  'f-e15',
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
const COMMIT_SHA = 'b81e0d4a91f3c2e78b6a0415c9d2e8f1a7c3d5e2';
const SHOWN = Object.freeze({ mounted: true, visible: true, focused: true });
const NOOP = () => {};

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
  '10:10:04.00 Error: connection to vps-ams lost',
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
  state: 'running' | 'cancelled' | 'failed' | 'succeeded';
  steps: readonly DeploymentStepV1[];
  logLines: readonly string[];
  liveUrl: string | null;
  pendingDomain?: boolean;
  durationMs: number;
  title: string;
  subtitle: string;
  note: string | null;
  showDeployLogAction?: boolean;
  secondaryLabel: string | null;
  cancelLabel?: string | null;
  primaryLabel: string | null;
  showDots: boolean;
}>;

const FIRST_DEPLOY_SCENES: Record<
  Exclude<DeployFlowSceneId, 'f-c1' | 'f-d1' | 'f-e12'>,
  FirstDeploySceneConfig
> = {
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
    logLines: RUN_LOG_LINES,
    liveUrl: null,
    durationMs: 41_000,
    title: 'Deploying storefront',
    subtitle: 'vps-ams deploys main at b81e0d4 · 0:41',
    note: 'You can close this; it keeps going',
    cancelLabel: 'Cancel deploy',
    secondaryLabel: 'Close',
    primaryLabel: null,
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
    logLines: CANCELLED_LOG_LINES,
    liveUrl: null,
    durationMs: 62_000,
    title: 'Deploy canceled',
    subtitle: 'storefront is saved. Deploy it when you’re ready.',
    note: 'Nothing changed on vps-ams',
    secondaryLabel: 'Open environment',
    primaryLabel: 'Done',
    showDots: false,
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
    logLines: OFFLINE_LOG_LINES,
    liveUrl: null,
    durationMs: 192_000,
    title: 'Deploying storefront',
    subtitle: 'vps-ams deploys main at b81e0d4 · 3:12',
    note: 'You can close this; it keeps going',
    cancelLabel: 'Cancel deploy',
    secondaryLabel: 'Close',
    primaryLabel: null,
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
    logLines: VERCEL_LOG_LINES,
    liveUrl: null,
    durationMs: 38_000,
    title: 'Deploying storefront',
    subtitle: 'Vercel builds main at b81e0d4 · 0:38',
    note: 'You can close this; it keeps going',
    cancelLabel: 'Cancel deploy',
    secondaryLabel: 'Close',
    primaryLabel: null,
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
    logLines: FAIL_LOG_LINES,
    liveUrl: null,
    durationMs: 117_000,
    title: 'Couldn’t deploy storefront',
    subtitle: 'The new version didn’t pass its health check. Nothing new is serving.',
    note: 'The fix and Deploy again are on the environment',
    secondaryLabel: 'Close',
    primaryLabel: 'Open environment',
    showDots: false,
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
    logLines: VERCEL_LOG_LINES,
    liveUrl: 'https://storefront-fathom.vercel.app',
    durationMs: 120_000,
    title: 'storefront is live',
    subtitle: 'Production on Vercel',
    note: null,
    showDeployLogAction: true,
    secondaryLabel: 'Open environment',
    primaryLabel: 'Done',
    showDots: true,
  },
  'f-e15': {
    platformTitle: null,
    builder: { name: 'vps-ams', machine: true },
    state: 'succeeded',
    steps: [
      { id: 'sync', label: 'Sync', state: 'succeeded', durationMs: 4_000 },
      { id: 'build', label: 'Build', state: 'succeeded', durationMs: 96_000 },
      { id: 'migrate', label: 'Migrate', state: 'succeeded', durationMs: 8_000 },
      { id: 'rollout', label: 'Roll out', state: 'succeeded', durationMs: 10_000 },
      { id: 'route', label: 'Route', state: 'succeeded', durationMs: 2_000 },
    ],
    logLines: RUN_LOG_LINES,
    liveUrl: null,
    durationMs: 120_000,
    title: 'storefront is live',
    subtitle: 'Production on vps-ams',
    note: null,
    showDeployLogAction: true,
    secondaryLabel: 'Open environment',
    primaryLabel: 'Done',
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
    logLines: VERCEL_LOG_LINES,
    liveUrl: 'https://storefront-fathom.vercel.app',
    pendingDomain: true,
    durationMs: 120_000,
    title: 'storefront is live',
    subtitle: 'Production on Vercel',
    note: null,
    showDeployLogAction: true,
    secondaryLabel: 'Open environment',
    primaryLabel: 'Done',
    showDots: true,
  },
};

function createSpecimenMachine(online: boolean) {
  const now = Date.now();
  return {
    id: MACHINE_ID,
    seq: 1,
    createdAt: now - 86_400_000,
    updatedAt: now,
    active: online,
    activeAt: online ? now : now - 600_000,
    installationId: 'install-vps-ams',
    metadata: {
      host: 'vps-ams',
      displayName: 'vps-ams',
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

function useSpecimenMachineSeed(online: boolean) {
  React.useLayoutEffect(() => {
    const previous = storage.getState().machines;
    const machine = createSpecimenMachine(online);
    storage.setState((state) => ({
      machines: { ...state.machines, [MACHINE_ID]: machine },
    }));
    return () => {
      storage.setState({ machines: previous });
    };
  }, [online]);
}

function createFirstDeployTransport(config: FirstDeploySceneConfig): DeploymentReadTransportV1 {
  const now = Date.now();
  const startedAtMs = now - config.durationMs;
  const settledAtMs = config.state === 'running' ? undefined : now;
  const deploymentId = 'deploy-storefront-1';
  const isPlatform = config.platformTitle !== null;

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
              pluginId: 'happier.vercel',
              localId: 'vercel-deploy',
            },
          },
          machines: [],
          members: [],
        }
      : {
          machines: [MACHINE_ID],
          members: [{ machineId: MACHINE_ID, installationId: 'install-vps-ams', state: 'active' as const }],
        }),
  });

  const envHeader = createDeploymentEnvironmentHeaderV1({
    id: ENVIRONMENT_ID,
    serverId: SERVER_ID,
    projectSourceId: PROJECT_SOURCE_ID,
    controllerMachineId: MACHINE_ID,
    runtimeTargetLinkId: TARGET_LINK_ID,
    protection: 'production',
    updatedAtMs: now,
  });

  const receiptHeader = createDeploymentReceiptHeaderV1({
    id: deploymentId,
    environmentId: ENVIRONMENT_ID,
    targetLinkId: TARGET_LINK_ID,
    state: config.state,
    requestedAtMs: startedAtMs - 1_000,
    startedAtMs,
    settledAtMs,
  });

  const historyItem = {
    ...receiptHeader,
    title: 'Deploy main',
    commitSubject: 'fix(api): retry the Stripe webhook once',
    source: { kind: 'repository', sha: COMMIT_SHA, ref: 'main' },
    actor: { actorKind: 'person', accountId: ACCOUNT_ID },
    steps: [...config.steps],
    ...(config.state === 'failed'
      ? {
          failure: {
            code: 'health_check_failed',
            message: 'The new version didn’t pass its health check. Nothing new is serving.',
            retryable: true,
          },
        }
      : {}),
  };

  const receiptContent = {
    v: 1,
    sourceIntent: {
      kind: 'repository',
      ref: 'main',
      sha: COMMIT_SHA,
    },
    steps: [...config.steps],
    ...(config.liveUrl
      ? {
          liveAddress: { url: config.liveUrl },
        }
      : {}),
    ...(isPlatform
      ? {
          platform: {
            pluginId: 'happier.vercel',
            providerUrl: 'https://vercel.com/fathom/storefront/deployments',
            externalDeploymentId: 'dpl_b81e0d4',
          },
        }
      : {}),
  };

  const detail: DeploymentEnvironmentDetailV1 = {
    environment: envHeader,
    title: 'Production',
    projectSourceName: 'storefront',
    runtimeTargetLink: targetLink,
    liveAddress: config.liveUrl,
    liveVersionTitle: config.state === 'succeeded' ? 'fix(api): retry the Stripe webhook once' : null,
    currentDeployment: historyItem,
    content: null,
  };

  const domains = config.pendingDomain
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
          },
          title: 'shop.fathom.dev',
          content: {
            hostname: 'shop.fathom.dev',
            target: { service: 'web', port: 3000 },
            healthCheck: { path: '/healthz', expectStatus: 200 },
          },
        },
      ]
    : [];

  return {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null, coverage: 'complete' } }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    listHistory: async () => ({ ok: true, value: { items: [historyItem], nextCursor: null } }),
    readReceipt: async () => ({
      ok: true,
      value: {
        deployment: receiptHeader,
        facts: historyItem,
        content: receiptContent,
      },
    }),
    listDomains: async () => ({ ok: true, value: { items: domains, nextCursor: null } }),
  };
}

function createFixtureReadLogs(lines: readonly string[]): DeploymentReadLogs {
  return async () => ({
    ok: true,
    lines: lines.map((text, index) => ({
      lineNumber: index + 1,
      text,
      stream: text.includes('Error:') || text.includes('unhealthy') || text.includes('Health:') || text.includes('Type error')
        ? ('stderr' as const)
        : ('stdout' as const),
    })),
    truncated: false,
  });
}

function FirstDeploySceneModal(
  props: CustomModalInjectedProps & Readonly<{ scene: Exclude<DeployFlowSceneId, 'f-c1' | 'f-d1' | 'f-e12'> }>,
) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const gutterPx = useFlowSheetGutterPx();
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

  const handlePhase = React.useCallback((_phase: DeploymentFirstDeployPhase, _liveAddress: string | null) => {}, []);

  React.useEffect(() => {
    setChrome?.({
      kind: 'card',
      header: 'question',
      screenKey: props.scene,
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      title: config.title,
      subtitle: config.subtitle,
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
        <ModalCardFooterActions
          note={config.note}
          noteAction={config.showDeployLogAction ? { label: 'Deploy log', onPress: NOOP } : undefined}
        >
          {config.cancelLabel ? (
            <RoundButton
              testID="deploy-scene.cancel"
              size="small"
              display="inverted"
              title={config.cancelLabel}
              onPress={onClose}
            />
          ) : null}
          {config.secondaryLabel ? (
            <RoundButton
              testID="deploy-scene.secondary"
              size="small"
              display="inverted"
              title={config.secondaryLabel}
              onPress={onClose}
            />
          ) : null}
          {config.primaryLabel ? (
            <RoundButton
              testID="deploy-scene.primary"
              title={config.primaryLabel}
              onPress={onClose}
            />
          ) : null}
        </ModalCardFooterActions>
      ),
    });
  }, [config, onClose, props.scene, setChrome]);

  return (
    <CorePluginUiPresentationScope>
      <View style={{ paddingHorizontal: gutterPx, paddingBottom: 0 }}>
        <DeploymentFirstDeployCardView
          serverId={SERVER_ID}
          environmentId={ENVIRONMENT_ID}
          accountId={ACCOUNT_ID}
          phone={phone}
          platformTitle={config.platformTitle}
          subject={{
            appName: 'storefront',
            builder: config.builder,
            what: 'main',
            environmentTitle: 'Production',
          }}
          controller={controller}
          demand={SHOWN}
          readLogs={readLogs}
          runCaption={runCaption}
          onOpenEnvironment={onClose}
          onPhase={handlePhase}
          onAddAddress={onClose}
        />
      </View>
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
      footer: (
        <ModalCardFooterActions note="Fix the build, then Deploy again on the environment">
          <RoundButton testID="deploy-scene.secondary" size="small" display="inverted" title="Close" onPress={onClose} />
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
          progress={{
            phase: 'deploy',
            environmentId: ENVIRONMENT_ID,
            projectSourceId: PROJECT_SOURCE_ID,
          }}
          failure={{
            errorCode: 'deployment_failed',
            message: 'Command "next build" exited with 1',
          }}
          appName="storefront"
          environmentTitle="Production"
          platformTitle="Vercel"
          steps={steps}
          logLines={PARTIAL_LOG_LINES}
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

function SetupSceneModal(props: CustomModalInjectedProps) {
  const phone = useDeviceType() === 'phone';
  const { setChrome, onClose } = props;
  const [frame, setFrame] = React.useState<DeploymentDraftFrame | null>(null);
  const advancedRef = React.useRef(false);

  useSpecimenMachineSeed(true);

  const lifetime = React.useMemo<ServerAccountScopeLifetime>(() => {
    const abort = new AbortController();
    return {
      scope: { serverId: SERVER_ID, accountId: ACCOUNT_ID },
      isCurrent: () => true,
      signal: abort.signal,
    } as unknown as ServerAccountScopeLifetime;
  }, []);

  const prepareRailpack = React.useMemo<DeploymentRailpackPreparation>(
    () => ({
      scope: { serverId: SERVER_ID, accountId: ACCOUNT_ID },
      recognized: {
        status: 'ready',
        facts: {
          rootFiles: ['package.json', 'next.config.ts'],
          environmentExample: null,
          healthPath: '/healthz',
          staticOutputDirectory: null,
          partial: false,
          applications: [
            {
              root: '.',
              framework: 'nextjs',
              runtime: 'node',
              startCommand: 'pnpm start',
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
        <ModalCardFooterActions note={frame?.waitingFor ?? 'Deploys main on vps-ams · free'}>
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

  return (
    <CorePluginUiPresentationScope>
      <DeploymentEnvironmentDraft
        lifetime={lifetime}
        sourceId={PROJECT_SOURCE_ID}
        phone={phone}
        actions={null}
        initialMachineId={MACHINE_ID}
        prepareRailpack={prepareRailpack}
        steps={stepsHost}
        onApprovalRequested={NOOP}
        onSaved={NOOP}
        onDiscard={onClose}
      />
    </CorePluginUiPresentationScope>
  );
}

function WhereSceneModal(props: CustomModalInjectedProps) {
  const phone = useDeviceType() === 'phone';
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

  return (
    <CorePluginUiPresentationScope>
      <DeployWhereSpecimen phone={phone} lead />
    </CorePluginUiPresentationScope>
  );
}

export function DeployFlowSceneModal(
  props: CustomModalInjectedProps & Readonly<{ scene: DeployFlowSceneId }>,
) {
  if (props.scene === 'f-c1') return <WhereSceneModal {...props} />;
  if (props.scene === 'f-d1') return <SetupSceneModal {...props} />;
  if (props.scene === 'f-e12') return <PartialSceneModal {...props} />;
  return <FirstDeploySceneModal {...props} scene={props.scene} />;
}
