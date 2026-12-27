import * as React from 'react';

import { useMountedShouldContinue } from '@/hooks/ui/useMountedShouldContinue';

type PendingReview<T, TResult> = Readonly<{
  review: T;
  settle: (result: TResult | false) => void;
}>;

/** A pending service review settles on decision, replacement, cancellation or unmount. */
export function useLocalServiceReview<
  T extends Readonly<{ signal?: AbortSignal }>,
  TResult = boolean,
>(scopeKey?: string): Readonly<{
  pending: PendingReview<T, TResult> | null;
  request: (review: T) => Promise<TResult | false>;
}> {
  const isMounted = useMountedShouldContinue();
  const [pending, setPending] = React.useState<PendingReview<T, TResult> | null>(null);
  const current = React.useRef<PendingReview<T, TResult> | null>(null);
  const request = React.useCallback(
    (review: T) =>
      new Promise<TResult | false>((resolve) => {
        current.current?.settle(false);
        if (!isMounted() || review.signal?.aborted) {
          resolve(false);
          return;
        }
        let settled = false;
        const onAbort = () => entry.settle(false);
        const entry: PendingReview<T, TResult> = {
          review,
          settle: (result) => {
            if (settled) return;
            settled = true;
            review.signal?.removeEventListener('abort', onAbort);
            if (current.current === entry) {
              current.current = null;
              setPending(null);
            }
            resolve(result);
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
