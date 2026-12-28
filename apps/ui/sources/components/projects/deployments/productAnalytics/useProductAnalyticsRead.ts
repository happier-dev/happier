import * as React from 'react';
import { createCoalescedScheduler, type CoalescedScheduler } from '@happier-dev/plugin-sdk/async';

export function useProductAnalyticsRead(
  refreshKey: number | null | undefined,
  refreshRevision: number | undefined,
  read: (lastEventAt: number | null, signal: AbortSignal) => Promise<void>,
) {
  const scheduler = React.useRef<CoalescedScheduler | null>(null);
  const latest = React.useRef<number | null>(null);
  const active = refreshKey !== undefined;
  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const current = createCoalescedScheduler({ drain: () => read(latest.current, controller.signal) });
    scheduler.current = current;
    return () => {
      scheduler.current = null;
      current.dispose();
      controller.abort();
    };
  }, [active, read]);
  React.useEffect(() => {
    if (refreshKey === undefined) return;
    latest.current = refreshKey;
    scheduler.current?.trigger();
  }, [read, refreshKey, refreshRevision]);
}
