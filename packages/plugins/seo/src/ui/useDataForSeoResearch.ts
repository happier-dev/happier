import { useState } from 'react';
import { isPluginActionConfirmationDeclined, type PluginActionExecution } from '@happier-dev/plugin-ui';
import { seoSentence, type SeoFailure } from './useSeoRead.js';

type ResearchResult<Result> = { queryKey: string } & (
  | { status: 'success'; data: Result }
  | { status: 'failed'; failure: SeoFailure }
);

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
    } else if (outcome.status === 'outcomeUnknown' ||
      (outcome.status === 'error' && !isPluginActionConfirmationDeclined(outcome))) {
      setSettled({ queryKey, status: 'failed', failure: outcome });
    }
  }

  return { result, run };
}
