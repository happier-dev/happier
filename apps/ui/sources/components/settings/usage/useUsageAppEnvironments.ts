import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import {
  listUsageAppEnvironments,
  type UsageAppEnvironment,
} from '@/sync/api/account/usageAppCallsAccounting';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/**
 * The viewer's app Environments for the Sources chooser or an already selected app scope.
 * Keep the settled list for this page and Account so reopening the chooser can use it again.
 */
export function useUsageAppEnvironments(
  authority: ServerAccountScopeLifetime | null,
  enabled: boolean,
): readonly UsageAppEnvironment[] | null {
  const [read, setRead] = React.useState<Readonly<{
    authority: ServerAccountScopeLifetime;
    environments: readonly UsageAppEnvironment[];
  }> | null>(null);
  const environments = read?.authority === authority ? read.environments : null;
  const presentation = useLayoutPresentationSignal();
  useHostActivelyViewedEffect(viewed => {
    if (!viewed || !enabled || environments !== null || !authority?.isCurrent()) return;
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
            setRead({ authority, environments });
        } catch {
          /* Not offering Your apps is this read's only failure presentation. */
        }
      })();
      return () => {
        retired.dispose();
        controller.abort();
      };
    });
  }, [authority, enabled, environments, presentation]);
  return environments;
}
