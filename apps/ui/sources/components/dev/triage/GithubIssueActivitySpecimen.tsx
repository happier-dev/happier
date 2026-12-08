import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type {
  PluginUiHostApi,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import { renderSurface } from '@happier-dev/plugins-scm-github/happier-plugin-ui/github-detail-native';

import {
  BundledPluginSurfaceMount,
  createBundledPluginFixtureHostApi,
  createSpecimenActionControls,
} from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';
import {
  createPluginSurfaceContext,
  usePluginSurfaceEnvironment,
} from '@/components/plugins/surfaces/pluginSurfaceContext';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import {
  HAPPIER_PAGE_METRICS,
  HappierColumnEdgeContext,
} from '@happier-dev/plugin-ui/presentation';

/**
 * Dev-only (work-loop R3 `external-act` / `external-int`): GitHub's own issue detail, the module PRs & Issues mounts,
 * on fixture reads for tidewater/checkout-web#903, so its Activity comment box can be judged without a connected
 * GitHub. The comment Action is answered here (nothing reaches GitHub); the Internal switch opens the host's real
 * item thread for the signed-in Account (its first comment is only sent if someone presses Send).
 */

const PLUGIN_ID = 'happier.scm.forge.github';
const SOURCE = { pluginId: PLUGIN_ID, localId: 'github' };
const NOW = 1_795_900_000_000;
const HOUR = 3_600_000;

// GitHub's own Action ids (its triage contribution); this fixture answers only these reads and the comment write.
const READ_CAPABILITIES = 'triage/read-github-capabilities';
const READ_OVERVIEW = 'triage/read-github-overview';
const READ_FEEDBACK = 'triage/read-github-feedback';
const COMMENT_CREATE = 'github/comment/create';

const ENTRY_REF = {
  source: SOURCE,
  kindId: 'issue',
  collisionScope: 'github:1296269',
  entryId: '903',
} as const;

const LAUNCH_INPUT = {
  v: 1,
  instance: {
    v: 1,
    instance: {
      source: SOURCE,
      sourceInstanceId: '9d2a6b1e-6c1a-4b7d-9f31-1d4a6c8b2e70',
    },
    binding: {
      purpose: 'triage',
      account: {
        service: { pluginId: PLUGIN_ID, localId: 'github-account' },
        accountId: 'account-1',
      },
    },
    localInstanceKey: 'github.com',
    configuration: { v: 1, token: 'github-configuration-token-v1' },
  },
  observation: {
    entryRef: ENTRY_REF,
    observedAtMs: NOW,
    locator: {
      v: 1,
      webUrl: 'https://github.com/tidewater/checkout-web/issues/903',
      displayPath: 'tidewater/checkout-web#903',
      routingToken: 'tidewater/checkout-web',
    },
    snapshot: {
      v: 1,
      title: 'Checkout button stays disabled after Apple Pay is cancelled',
      scopeLabel: 'tidewater/checkout-web',
      state: { presentation: 'active', nativeLabel: 'Open' },
      facts: [],
    },
    viewer: { involvement: ['mentioned'] },
  },
  linkedSessions: [],
};

const COMMENTS = [
  {
    id: 'IC_1',
    author: 'priya-raman',
    createdAtMs: NOW - 3 * HOUR,
    body: 'On iOS Safari, cancelling the Apple Pay sheet leaves Place order disabled until the page reloads.',
  },
  {
    id: 'IC_2',
    author: 'jlindqvist',
    createdAtMs: NOW - 2 * HOUR,
    body: 'Same on Android Chrome with Google Pay, for what it’s worth.',
  },
];

function answer(actionId: string, input: unknown): unknown {
  if (actionId === READ_CAPABILITIES) {
    return {
      kind: 'capabilities',
      operations: {
        commentCreate: { kind: 'available' },
        commentEdit: { kind: 'available' },
        issueComment: { kind: 'available' },
        issueClose: { kind: 'available' },
      },
      mergeMethods: {
        merge: { kind: 'available' },
        squash: { kind: 'available' },
        rebase: { kind: 'available' },
      },
    };
  }
  if (actionId === READ_OVERVIEW) {
    return {
      kind: 'overview',
      kindId: 'issue',
      observedAtMs: NOW,
      title: LAUNCH_INPUT.observation.snapshot.title,
      state: 'open',
      labels: ['bug', 'payments'],
      assignees: [],
      milestone: null,
      issueType: 'Bug',
      locked: false,
      body: 'Cancelling the wallet sheet should return the checkout to a ready state.',
    };
  }
  if (actionId === READ_FEEDBACK) {
    const connection = (input as { connection?: string }).connection;
    // Every page states what it left out, as GitHub's reader does.
    const page = { omittedRowCount: 0, projectionTruncated: false };
    return connection === 'comments'
      ? { kind: 'comments', rows: COMMENTS, ...page }
      : connection === 'checks'
        ? { kind: 'checks', headRevision: null, state: 'none', rows: [], ...page }
        : { kind: connection, rows: [], ...page };
  }
  if (actionId === COMMENT_CREATE || actionId.includes(COMMENT_CREATE)) {
    const body = (input as { body?: string }).body ?? '';
    return {
      kind: 'applied',
      effect: 'changed',
      comment: {
        id: `IC_${Date.now()}`,
        body,
        author: 'you',
        createdAtMs: Date.now(),
      },
    };
  }
  throw new Error(`The GitHub issue fixture does not answer ${actionId}.`);
}

export function GithubIssueActivitySpecimen(
  props: Readonly<{ width: number | null }>,
) {
  const environment = usePluginSurfaceEnvironment(
    resolveLocalServicePreviewPlatform(),
  );
  const serverIds = React.useMemo(() => [getActiveServerId()], []);
  const binding =
    [...useServerCredentialAccountScopeBindings(serverIds).values()][0] ?? null;
  const context = React.useMemo(
    () =>
      createPluginSurfaceContext({
        mount: { kind: 'embedded', role: 'section', presentation: 'content' },
        target: { kind: 'app' },
        accountScope: binding?.scope ?? { serverId: 'home', accountId: 'dev' },
        accountEncryptionMode: 'plain',
        environment,
        translations: {},
        targetedContributions: {
          target: {
            pluginId: PLUGIN_ID,
            occurrenceId: 'dev-github-issue',
            sourceCustody: {
              kind: 'development',
              registeredRootId: 'dev-github-issue',
            },
          },
          points: [],
        },
      } as Parameters<typeof createPluginSurfaceContext>[0]) as SurfaceContext,
    [binding?.scope, environment],
  );
  const execute = React.useCallback(
    async (actionId: string, input: unknown) => answer(actionId, input),
    [],
  );
  const actionControls = React.useMemo(
    () => createSpecimenActionControls(execute),
    [execute],
  );
  // The Internal thread is the host's real item thread, for the signed-in Account.
  const presentation = React.useMemo(
    () => ({
      actionControls: actionControls.controls,
      automations: {
        accountLifetime: binding,
        target: { kind: 'app' as const },
        isCurrent: () => true,
      },
    }),
    [actionControls, binding],
  );
  const hostApi = React.useMemo<PluginUiHostApi>(() => {
    const base = createBundledPluginFixtureHostApi(
      context,
      { executeAction: execute },
      'GitHub issue',
    );
    return {
      ...base,
      watchResource: (async () => ({
        subscriptionId: 'dev-github-issue',
        dispose() {},
      })) as unknown as PluginUiHostApi['watchResource'],
      deviceState: (async () => ({
        status: 'ready',
        value: null,
      })) as unknown as PluginUiHostApi['deviceState'],
      version: () => ({
        ...base.version(),
        methods: [...base.version().methods, 'actionControl'],
      }),
      actionControl: actionControls.actionControl,
    };
  }, [actionControls, context, execute]);
  const module = React.useMemo(() => ({ renderSurface }), []);
  if (!binding) return null;
  return (
    <View style={styles.page} testID="github-issue-activity-specimen">
      <View
        style={[
          styles.frame,
          props.width ? { width: props.width } : styles.fill,
        ]}
      >
        <HappierColumnEdgeContext.Provider
          value={HAPPIER_PAGE_METRICS.sheetInsetPx}
        >
          <BundledPluginSurfaceMount
            module={module as never}
            pluginId={PLUGIN_ID}
            displayName="GitHub"
            context={context}
            hostApi={hostApi}
            launchInput={LAUNCH_INPUT as never}
            presentation={presentation}
          />
        </HappierColumnEdgeContext.Provider>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    backgroundColor: theme.colors.surface.base,
  },
  frame: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() },
  fill: { flex: 1 },
}));
