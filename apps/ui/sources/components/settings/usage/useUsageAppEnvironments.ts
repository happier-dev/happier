import * as React from 'react';
import { readDeploymentHomeWake } from '@/components/projects/deployments/useDeploymentProject';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import {
  listUsageAppEnvironments,
  type UsageAppEnvironment,
} from '@/sync/api/account/usageAppCallsAccounting';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

type AppEnvironmentsRead = Readonly<{ authority: ServerAccountScopeLifetime }> & (
  | Readonly<{ kind: 'loaded'; environments: readonly UsageAppEnvironment[] }>
  | Readonly<{ kind: 'failed' | 'retrying'; environments?: readonly UsageAppEnvironment[] }>
);

/**
 * The viewer's app Environments for the Sources chooser or an already selected app scope.
 * Keep the settled list for this page and Account so reopening the chooser can use it again.
 */
export function useUsageAppEnvironments(
  authority: ServerAccountScopeLifetime | null,
  enabled: boolean,
) {
  const [read, setRead] = React.useState<AppEnvironmentsRead | null>(null);
  const current = read?.authority === authority ? read : null;
  const retry = React.useCallback(() => {
    setRead(previous => previous?.kind === 'failed' && previous.authority === authority
      ? { ...previous, kind: 'retrying' }
      : previous);
  }, [authority]);
  React.useEffect(() => {
    if (!authority) return;
    // Keep observing while the chooser is closed. Only existing presentation demand starts the read.
    return subscribeHomeAccountChange(event => {
      if (!authority.isCurrent() || !areServerProfileIdentifiersEquivalent(event.serverId, authority.scope.serverId)) return;
      const wake = readDeploymentHomeWake(event);
      if (!wake || wake === 'all' || !wake.some(hint => hint.deploymentId === undefined && !hint.activityChanged)) return;
      setRead(previous => {
        if (previous?.authority === authority) return { ...previous, kind: 'retrying' };
        return enabled ? { authority, kind: 'retrying' } : previous;
      });
    });
  }, [authority, enabled]);
  const presentation = useLayoutPresentationSignal();
  useHostActivelyViewedEffect(viewed => {
    if (!viewed || !enabled || !authority?.isCurrent() || current?.kind === 'loaded' || current?.kind === 'failed') return;
    return followSignal(presentation, presented => {
      if (!presented || !authority.isCurrent()) return;
      const controller = new AbortController();
      const retired = authority.onRetire(() => controller.abort());
      const { serverId, accountId } = authority.scope;
      const settle = (next: AppEnvironmentsRead) => {
        if (controller.signal.aborted || !authority.isCurrent()) return;
        // A deployment wake can be queued before React cleans up this request.
        setRead(previous => (previous?.authority === authority ? previous : null) === current ? next : previous);
      };
      void (async () => {
        try {
          const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
          if (controller.signal.aborted || !authority.isCurrent()) return;
          const environments = await listUsageAppEnvironments(
            createFrontDoorUiActionExecutor(undefined, {
              serverId,
              expectedAccountId: accountId,
            }),
            serverId,
            controller.signal,
          );
          settle({ authority, kind: 'loaded', environments });
        } catch {
          settle({ authority, kind: 'failed', environments: current?.environments });
        }
      })();
      return () => {
        retired.dispose();
        controller.abort();
      };
    });
  }, [authority, enabled, current, presentation]);
  return {
    environments: current?.environments ?? null,
    retry: current?.kind === 'failed' || (current?.kind === 'retrying' && !current.environments) ? retry : undefined,
    retrying: current?.kind === 'retrying',
  };
}
