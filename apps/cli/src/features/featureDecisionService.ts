import { applyFeatureDependencies, evaluateFeatureDecisionBase } from '@happier-dev/protocol/features/featureDecisionEngine';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';
import { createFeatureDecision } from '@happier-dev/protocol/features/decision';
import { resolveUiFeatureToggleEnabled } from '@happier-dev/protocol/actions/settings/featurePreferenceMutations';
import { getCanonicalFeatureId, isFeatureServerRepresented } from '@happier-dev/protocol/features/catalog';
import { isServerFeatureOperationReady } from '@happier-dev/protocol/features/payload/capabilities/teamCredentialCapabilities';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import type { FeatureDecision, FeatureId } from '@happier-dev/protocol';

import {
  createCliFeatureDecisionInputs,
  loadCliFeatureDecisionInputsForServer,
  type CliFeatureDecisionInputs,
} from './featureDecisionInputs';
import {
  type CliServerFeaturesSnapshot,
} from './serverFeaturesClient';

export type { CliServerFeaturesSnapshot } from './serverFeaturesClient';

function resolveCliFeatureDecisionFromInputs(
  inputs: CliFeatureDecisionInputs,
  settings?: Parameters<typeof resolveUiFeatureToggleEnabled>[0],
): FeatureDecision {
  const memo = new Map<FeatureId, FeatureDecision>();

  const resolve = (featureId: FeatureId): FeatureDecision => {
    featureId = getCanonicalFeatureId(featureId);
    const cached = memo.get(featureId);
    if (cached) return cached;

    const serverRepresented = isFeatureServerRepresented(featureId);

    const featureInputs = createCliFeatureDecisionInputs({
      featureId,
      env: inputs.env,
      serverSnapshot: inputs.serverSnapshot,
    });

    // Global policy gates apply before any server probing.
    const globalDecision = evaluateFeatureDecisionBase({
      featureId,
      scope: { scopeKind: 'runtime' },
      supportsClient: true,
      buildPolicy: featureInputs.buildPolicy,
      localPolicyEnabled: featureInputs.localPolicyEnabled
        && (!settings || resolveUiFeatureToggleEnabled(settings, featureId)),
      serverSupported: true,
      serverEnabled: true,
    });

    if (globalDecision.blockedBy && globalDecision.blockedBy !== 'server') {
      memo.set(featureId, globalDecision);
      return globalDecision;
    }

    if (!serverRepresented) {
      const out = applyFeatureDependencies({
        featureId,
        baseDecision: globalDecision,
        resolveDependencyDecision: resolve,
      });

      memo.set(featureId, out);
      return out;
    }

    if (!inputs.serverSnapshot) {
      const out = createFeatureDecision({
        featureId,
        state: 'unknown',
        blockedBy: 'server',
        blockerCode: 'probe_failed',
        diagnostics: ['server_probe:missing'],
        evaluatedAt: Date.now(),
        scope: { scopeKind: 'runtime' },
      });
      memo.set(featureId, out);
      return out;
    }

    if (inputs.serverSnapshot.status === 'unsupported') {
      const out = createFeatureDecision({
        featureId,
        state: 'unsupported',
        blockedBy: 'server',
        blockerCode: inputs.serverSnapshot.reason === 'endpoint_missing' ? 'endpoint_missing' : 'misconfigured',
        diagnostics: [`server_unsupported:${inputs.serverSnapshot.reason}`],
        evaluatedAt: Date.now(),
        scope: { scopeKind: 'runtime' },
      });
      memo.set(featureId, out);
      return out;
    }

    if (inputs.serverSnapshot.status === 'error') {
      const out = createFeatureDecision({
        featureId,
        state: 'unknown',
        blockedBy: 'server',
        blockerCode: 'probe_failed',
        diagnostics: [`server_error:${inputs.serverSnapshot.reason}`],
        evaluatedAt: Date.now(),
        scope: { scopeKind: 'runtime' },
      });
      memo.set(featureId, out);
      return out;
    }

    // The bit says the capability is switched on; the exact Home's own
    // readiness says whether it can serve it. Both are this Home's answer, so
    // the one decision every consumer reads composes them here rather than in
    // each advertising or admitting host.
    const serverEnabled = readServerEnabledBit(inputs.serverSnapshot.features, featureId) === true
      && isServerFeatureOperationReady(inputs.serverSnapshot.features, featureId);
    const baseDecision = evaluateFeatureDecisionBase({
      featureId,
      scope: { scopeKind: 'runtime' },
      supportsClient: true,
      buildPolicy: featureInputs.buildPolicy,
      localPolicyEnabled: featureInputs.localPolicyEnabled,
      serverSupported: true,
      serverEnabled,
    });

    const out = applyFeatureDependencies({
      featureId,
      baseDecision,
      resolveDependencyDecision: resolve,
    });

    memo.set(featureId, out);
    return out;
  };

  return resolve(inputs.featureId);
}

export function resolveCliFeatureDecision(params: {
  featureId: FeatureId;
  env?: ProcessEnvInput;
  serverSnapshot?: CliServerFeaturesSnapshot;
  settings?: Parameters<typeof resolveUiFeatureToggleEnabled>[0];
}): FeatureDecision {
  const inputs = createCliFeatureDecisionInputs({
    featureId: params.featureId,
    env: params.env,
    serverSnapshot: params.serverSnapshot,
  });
  return resolveCliFeatureDecisionFromInputs(inputs, params.settings);
}

/** The single owner of the plugin UI feature ids used by the projection. */
export const PLUGIN_UI_PROJECTION_FEATURE_IDS = {
  hostedWeb: 'plugins.ui.hostedWeb',
  reactNativeBundles: 'plugins.ui.reactNativeBundles',
} as const satisfies Readonly<Record<'hostedWeb' | 'reactNativeBundles', FeatureId>>;

/** The projection currentness key for the server-backed plugin UI tiers. */
export function readPluginUiProjectionFeatureDecisionKey(params: Readonly<{
  env?: ProcessEnvInput;
  serverSnapshot?: CliServerFeaturesSnapshot;
}>): string {
  const hostedWeb = resolveCliFeatureDecision({
    featureId: PLUGIN_UI_PROJECTION_FEATURE_IDS.hostedWeb,
    env: params.env,
    ...(params.serverSnapshot ? { serverSnapshot: params.serverSnapshot } : {}),
  });
  const reactNativeBundles = resolveCliFeatureDecision({
    featureId: PLUGIN_UI_PROJECTION_FEATURE_IDS.reactNativeBundles,
    env: params.env,
    ...(params.serverSnapshot ? { serverSnapshot: params.serverSnapshot } : {}),
  });
  return `${hostedWeb.state}|${reactNativeBundles.state}`;
}

type PluginUiFeatureDecisionSubscribe = (
  listener: (snapshot: CliServerFeaturesSnapshot | undefined) => void,
) => () => void;

/** Connects the snapshot owner to the existing plugin projection invalidation owner. */
export function observePluginUiFeatureDecisions(
  subscribe: PluginUiFeatureDecisionSubscribe,
  invalidateProjection: () => void,
): () => void {
  let previous = readPluginUiProjectionFeatureDecisionKey({});
  return subscribe(snapshot => {
    const next = readPluginUiProjectionFeatureDecisionKey({ serverSnapshot: snapshot });
    if (next === previous) return;
    previous = next;
    invalidateProjection();
  });
}

export async function resolveCliFeatureDecisionForServer(params: {
  featureId: FeatureId;
  env?: ProcessEnvInput;
  serverUrl: string;
  timeoutMs?: number;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET';
    path: string;
  }>) => Readonly<Record<string, string>> | null;
}): Promise<Readonly<{ decision: FeatureDecision; serverSnapshot?: CliServerFeaturesSnapshot }>> {
  const inputs = await loadCliFeatureDecisionInputsForServer({
    featureId: params.featureId,
    env: params.env,
    serverUrl: params.serverUrl,
    timeoutMs: params.timeoutMs,
    ...(params.resolveAuthorizationHeaders
      ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
      : {}),
  });

  const decision = resolveCliFeatureDecisionFromInputs(inputs);

  return {
    decision,
    serverSnapshot: inputs.serverSnapshot,
  };
}
