import { useCallback, useEffect, useState } from 'react';
import { SOURCE_NAMES } from './sources.js';

type Read<T> =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; value: T }>
  | Readonly<{ kind: 'failed'; code: string; message: string }>;

export const errorCode = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : 'seo_read_failed';
export function errorMessage(error: unknown): string {
  const code = errorCode(error);
  const message = error instanceof Error ? error.message : undefined;
  if ((!message || message === code) && code === 'gsc_invalid_response') {
    return `${SOURCE_NAMES.gsc} returned an unreadable response.`;
  }
  return message ?? 'The read failed.';
}

/** One read per dependency change, abandoned when the inputs change or the page leaves. */
export function useSeoRead<T>(
  read: ((signal: AbortSignal) => Promise<T>) | null,
  deps: readonly unknown[],
  resetOnRead = false,
): [Read<T>, () => void] {
  const [state, setState] = useState<Read<T>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!read) return;
    if (resetOnRead) setState({ kind: 'loading' });
    const controller = new AbortController();
    read(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', value });
      },
      (error) => {
        if (!controller.signal.aborted)
          setState({
            kind: 'failed',
            code: errorCode(error),
            message: errorMessage(error),
          });
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller names the read's inputs.
  }, [...deps, attempt, read === null, resetOnRead]);
  return [state, useCallback(() => setAttempt((value) => value + 1), [])];
}
