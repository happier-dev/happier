import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { isPluginActionConfirmationDeclined, usePluginUiEphemeralSharedScope, type PluginActionExecution } from '@happier-dev/plugin-ui';
import { dataForSeoKeywordIdeasRef } from '@happier-dev/seo-protocol/v1';
import { seoSentence, useSeoRead, type Read, type SeoFailure } from './useSeoRead.js';

type ResearchResult<Result> = { queryKey: string } & (
  | { status: 'success'; data: Result }
  | { status: 'failed'; failure: SeoFailure }
);

/** Whether the DataForSEO plugin is here to ask for volume and difficulty. The question itself costs nothing. */
export function useDataForSeoOffered(host: PluginUiHostApi, enabled = true): [Read<unknown>, () => void] {
  const [read, retry] = useSeoRead<unknown>(
    enabled ? signal => host.executeAction('action.spec.get', {
      id: `${dataForSeoKeywordIdeasRef.pluginId}/actions/${dataForSeoKeywordIdeasRef.localId}`,
      includeOutputSchema: false,
    }, { signal }) : null,
    [host],
  );
  return [read, retry];
}

/** What the person last chose here. It lasts while the App is open and is stored nowhere. */
export function useLastChosen(key: string): [string, (value: string) => void] {
  const scope = usePluginUiEphemeralSharedScope();
  const [value, setValue] = useState('');
  const chosen = useRef<{ latest?: string } | null>(null);
  useEffect(() => {
    const lease = scope?.acquire(key, () => {
      const kept: { latest?: string } = {};
      return { value: kept, retainWhenIdle: true, dispose: () => { delete kept.latest; } };
    });
    chosen.current = lease?.value ?? null;
    if (lease?.value.latest !== undefined) setValue(lease.value.latest);
    return () => {
      chosen.current = null;
      lease?.release();
    };
  }, [scope, key]);
  return [value, useCallback((next: string) => {
    setValue(next);
    if (chosen.current) chosen.current.latest = next;
  }, [])];
}

/** The DataForSEO account every paid search of this App session runs on until the person changes it. */
export function useDataForSeoAccount() {
  return useLastChosen('research/account');
}

export function useDataForSeoResearch<Result>(
  query: readonly (string | number | null)[],
  decode: (result: unknown) => Result | null,
  unreadableMessage: string,
) {
  const [settled, setSettled] = useState<ResearchResult<Result> | null>(null);
  const queryKey = JSON.stringify(query);
  const result = settled?.queryKey === queryKey ? settled : null;

  async function run(execute: () => Promise<PluginActionExecution>) {
    setSettled(null);
    const outcome = await execute();
    if (outcome.status === 'success') {
      const data = decode(outcome.result);
      setSettled(data === null
        ? { queryKey, status: 'failed', failure: seoSentence('seo_research_unreadable', unreadableMessage) }
        : { queryKey, status: 'success', data });
      return data;
    } else if (outcome.status === 'outcomeUnknown' ||
      (outcome.status === 'error' && !isPluginActionConfirmationDeclined(outcome))) {
      setSettled({ queryKey, status: 'failed', failure: outcome });
    }
  }

  return { result, run };
}
