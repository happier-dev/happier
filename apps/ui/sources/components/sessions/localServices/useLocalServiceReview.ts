import * as React from 'react';

import { useMountedShouldContinue } from '@/hooks/ui/useMountedShouldContinue';

type PendingReview<T> = Readonly<{
  review: T;
  settle: (accepted: boolean) => void;
}>;

/** A pending service review settles on decision, replacement, cancellation or unmount. */
export function useLocalServiceReview<
  T extends Readonly<{ signal?: AbortSignal }>,
>(scopeKey?: string): Readonly<{
  pending: PendingReview<T> | null;
  request: (review: T) => Promise<boolean>;
}> {
  const isMounted = useMountedShouldContinue();
  const [pending, setPending] = React.useState<PendingReview<T> | null>(null);
  const current = React.useRef<PendingReview<T> | null>(null);
  const request = React.useCallback(
    (review: T) =>
      new Promise<boolean>((resolve) => {
        current.current?.settle(false);
        if (!isMounted() || review.signal?.aborted) {
          resolve(false);
          return;
        }
        let settled = false;
        const onAbort = () => entry.settle(false);
        const entry: PendingReview<T> = {
          review,
          settle: (accepted) => {
            if (settled) return;
            settled = true;
            review.signal?.removeEventListener('abort', onAbort);
            if (current.current === entry) {
              current.current = null;
              setPending(null);
            }
            resolve(accepted);
          },
        };
        current.current = entry;
        setPending(entry);
        review.signal?.addEventListener('abort', onAbort, { once: true });
      }),
    [isMounted],
  );
  React.useEffect(() => () => current.current?.settle(false), [scopeKey]);
  return { pending, request };
}
