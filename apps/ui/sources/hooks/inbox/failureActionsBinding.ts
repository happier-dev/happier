import type { PluginUiFailureActionsBindingV1 } from '@happier-dev/protocol/plugins/contributions/ui/failureActions';
import {
    readCurrentAppShellPluginUiProjection,
    readCurrentAppShellDeclarationsPending,
    subscribeCommittedAppShellPluginUiProjection,
} from '@/components/appShell/plugins/committedPluginUiProjection';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { sync } from '@/sync/sync';
import { readAddressedPluginAccountUiProjection } from '@/sync/domains/plugins/availability/projection';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type FailureActionsBinding = PluginUiFailureActionsBindingV1 & Readonly<{ pluginId: string }>;

/** An ambiguous contribution never silently chooses one plugin's investigation flow. */
export function readFailureActionsBinding(scope: ServerAccountScope | null): FailureActionsBinding | null {
  if (!scope) return null;
  return selectFailureActionsBinding(readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true }));
}

export async function readAddressedFailureActionsBinding(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal) {
  if (!lifetime.isCurrent() || signal?.aborted || !await isRuntimeFeatureEnabled({
    featureId: 'plugins.ui.reactNativeBundles', scope: { scopeKind: 'spawn', serverId: lifetime.scope.serverId }, signal,
  })) return null;
  return selectFailureActionsBinding(await readAddressedPluginAccountUiProjection(lifetime, signal));
}

function selectFailureActionsBinding(model: PluginUiProjectionModel | null): FailureActionsBinding | null {
  const declarations = Object.values(model?.surfacePlacementsById ?? {}).filter(view => view.failureActions !== undefined);
  if (declarations.length !== 1) return null;
  const view = declarations[0];
  return { pluginId: view.pluginId, ...view.failureActions! };
}

/** The shell's declaration source owns when an absent binding becomes a final answer. */
export function waitForFailureActionsBinding(scope: ServerAccountScope, signal?: AbortSignal): Promise<FailureActionsBinding | null> {
  const source = { scope, declarationsOnly: true } as const;
  // A receipt can be this Account's first plugin reader. Observing the shell's
  // census alone does not demand the Availability queue that produces it.
  const lifetime = captureActiveServerAccountScopeLifetime();
  const release = !signal?.aborted && lifetime && areServerAccountScopesEqual(lifetime.scope, scope)
    ? sync?.acquirePluginAccountAvailability?.(lifetime) : undefined;
  return new Promise<FailureActionsBinding | null>(resolve => {
    const settle = () => {
      const binding = signal?.aborted ? null : readFailureActionsBinding(scope);
      if (!signal?.aborted && !binding && readCurrentAppShellDeclarationsPending(source)) return;
      stop();
      signal?.removeEventListener('abort', settle);
      resolve(binding);
    };
    const stop = subscribeCommittedAppShellPluginUiProjection(settle);
    signal?.addEventListener('abort', settle);
    settle();
  }).finally(() => release?.());
}
