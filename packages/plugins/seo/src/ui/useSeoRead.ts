import { useCallback, useEffect, useRef, useState } from 'react';
import { projectPluginActionRejectionV1, usePluginTranslation, usePluginUiEphemeralSharedScope, type PluginActionExecution } from '@happier-dev/plugin-ui';
import type { SeoWords } from './words.js';

/** What a screen hands to `ActionFailure`: the App says the code in the person's language. */
export type SeoFailure = Extract<PluginActionExecution, { status: 'error' | 'outcomeUnknown' }>;

export type Read<T> =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; value: T }>
  | Readonly<{ kind: 'failed'; code: string; failure: SeoFailure }>;

export const errorCode = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : 'seo_read_failed';
export function seoFailure(error: unknown, text: SeoWords['text']): SeoFailure {
  const settled = projectPluginActionRejectionV1(error, text);
  const code = errorCode(error);
  if (code === 'seo_read_failed' || code === 'internal_error') {
    if (settled.status === 'error' || settled.status === 'outcomeUnknown') {
      const message = text('plugins.seo.ui.theReadFailed', 'The read failed.');
      return { ...settled, message, authoredMessage: message };
    }
  }
  return settled.status === 'error' || settled.status === 'outcomeUnknown' ? settled
    : seoSentence(errorCode(error), text('plugins.seo.ui.theReadFailed', 'The read failed.'));
}

/** A refusal this page words itself. */
export const seoSentence = (code: string, message: string): SeoFailure =>
  ({ status: 'error', code, message, authoredMessage: message, retryable: false });

/**
 * One read per dependency change, abandoned when the inputs change or the page leaves.
 * An identity change also hides the settled result immediately, even when a refresh would retain it.
 */
export function useSeoRead<T>(
  read: ((signal: AbortSignal) => Promise<T>) | null,
  deps: readonly unknown[],
  resetOnRead = false,
  options?: Readonly<{ retainKey?: string; identityKey?: string; active?: boolean }>,
): [Read<T>, () => void, (value: T) => void] {
  const text = usePluginTranslation();
  const hostScope = usePluginUiEphemeralSharedScope();
  const { active, retainKey, identityKey = retainKey } = options ?? {};
  const scope = retainKey === undefined ? null : hostScope;
  const [state, setState] = useState<{
    scope: typeof scope;
    key: typeof identityKey;
    read: Read<T>;
    completedInputs?: readonly unknown[];
  }>();
  const [attempt, setAttempt] = useState(0);
  const receive = useCallback((value: T, completedInputs?: readonly unknown[]) =>
    setState({ scope, key: identityKey, read: { kind: 'ready', value }, completedInputs }), [scope, identityKey]);
  const inputs = [...deps, attempt, read === null, resetOnRead, scope, retainKey, identityKey];
  useEffect(() => {
    if (active === false) return;
    // A tab can pause a read and reuse a settled result when it opens on the same inputs.
    if (active === true && state?.completedInputs?.every((input, index) => Object.is(input, inputs[index]))) return;
    const lease = retainKey === undefined ? null : scope?.acquire(retainKey, () => {
      const value: { latest?: T } = {};
      return { value, retainWhenIdle: true, dispose: () => { delete value.latest; } };
    });
    if (lease?.value.latest !== undefined) receive(lease.value.latest);
    else if (read && resetOnRead) setState({ scope, key: identityKey, read: { kind: 'loading' } });

    if (!read) return () => lease?.release();
    const controller = new AbortController();
    read(controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        if (lease) lease.value.latest = value;
        receive(value, active === true ? inputs : undefined);
      },
      (error) => {
        if (!controller.signal.aborted) setState({ scope, key: identityKey,
          read: { kind: 'failed', code: errorCode(error), failure: seoFailure(error, text) } });
      },
    );
    return () => {
      controller.abort();
      lease?.release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller names the read's inputs.
  }, [...inputs, active]);
  const current = state && state.scope === scope && state.key === identityKey ? state.read : { kind: 'loading' as const };
  return [current, useCallback(() => setAttempt((value) => value + 1), []), receive];
}

/** A continuation belongs to the first page that supplied it. Keep prior rows visible during retries. */
export function useSeoPagedRead<T extends { nextCursor: C | null }, C>(
  read: ((cursor: C | null, signal: AbortSignal) => Promise<T>) | null,
  merge: (previous: T, next: T) => T,
  deps: readonly unknown[],
) {
  const text = usePluginTranslation();
  const [first, retry] = useSeoRead(read && (signal => read(null, signal)), deps, true);
  const [continuation, setContinuation] = useState<{
    first: T; page: T; busy?: boolean; failure?: SeoFailure;
  }>();
  const inFlight = useRef<AbortController | null>(null);
  const firstPage = first.kind === 'ready' ? first.value : undefined;
  useEffect(() => {
    return () => {
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [firstPage, read === null]);
  const current = continuation && continuation.first === firstPage ? continuation : undefined;
  const page = current?.page ?? firstPage;
  async function loadMore() {
    if (!read || !firstPage || !page || page.nextCursor === null || inFlight.current) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setContinuation({ first: firstPage, page, busy: true });
    try {
      const next = await read(page.nextCursor, controller.signal);
      if (!controller.signal.aborted) setContinuation({ first: firstPage, page: merge(page, next) });
    } catch (error) {
      if (!controller.signal.aborted) setContinuation({
        first: firstPage, page, failure: seoFailure(error, text),
      });
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }
  const result = page && read ? { kind: 'ready' as const, value: page } : first;
  return {
    result, retry, loadMore,
    hasMore: read !== null && page !== undefined && page.nextCursor !== null,
    busy: current?.busy ?? false,
    failure: current?.failure,
  };
}
