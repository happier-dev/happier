import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import {
  listUsageAppEnvironments,
  type UsageAppEnvironment,
} from '@/sync/api/account/usageAppCallsAccounting';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

type AppEnvironmentsRead = Readonly<{ authority: ServerAccountScopeLifetime }> & (
  | Readonly<{ kind: 'loaded'; environments: readonly UsageAppEnvironment[] }>
  | Readonly<{ kind: 'failed' | 'retrying' }>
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
      ? { authority: previous.authority, kind: 'retrying' }
      : previous);
  }, [authority]);
  const presentation = useLayoutPresentationSignal();
  useHostActivelyViewedEffect(viewed => {
    if (!viewed || !enabled || !authority?.isCurrent() || current?.kind === 'loaded' || current?.kind === 'failed') return;
    return followSignal(presentation, presented => {
      if (!presented || !authority.isCurrent()) return;
      const controller = new AbortController();
      const retired = authority.onRetire(() => controller.abort());
      const { serverId, accountId } = authority.scope;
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
          if (!controller.signal.aborted && authority.isCurrent())
            setRead({ authority, kind: 'loaded', environments });
        } catch {
          if (!controller.signal.aborted && authority.isCurrent())
            setRead({ authority, kind: 'failed' });
        }
      })();
      return () => {
        retired.dispose();
        controller.abort();
      };
    });
  }, [authority, enabled, current, presentation]);
  return {
    environments: current?.kind === 'loaded' ? current.environments : null,
    retry: current?.kind === 'failed' || current?.kind === 'retrying' ? retry : undefined,
    retrying: current?.kind === 'retrying',
  };
}
