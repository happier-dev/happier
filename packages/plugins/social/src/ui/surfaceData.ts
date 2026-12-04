import { useCallback, useEffect, useMemo, useState } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { Constraints } from '../providers/contract.js';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '../actionIds.js';
import { projectSocialQueue, type SocialAccountFacts, type SocialOutcome, type SocialPartFacts } from './model.js';

export const socialRef = (localId: string) => ({ pluginId: SOCIAL_PLUGIN_ID, localId });

type Automation = PluginActionResultById['workflow.trigger.list']['sets'][number];
type HistoryRow = Readonly<{
  id: string;
  account: Readonly<{ service: ReturnType<typeof socialRef>; accountId: string }>;
  scheduledAt: number;
  parts: readonly SocialPartFacts[];
  outcome: SocialOutcome | null;
  automation: Automation | null;
  contentHash?: string;
}>;

async function readHistory(host: PluginUiHostApi, signal: AbortSignal) {
  const rows: HistoryRow[] = [];
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const result: JsonValue = await host.executeAction(socialRef(SOCIAL_ACTIONS.scheduledList), cursor ? { cursor } : {}, { signal });
    if (!result || typeof result !== 'object' || !('items' in result) || !('nextCursor' in result) || !Array.isArray(result.items)
      || (result.nextCursor !== null && typeof result.nextCursor !== 'string')) {
      throw new PluginError({ code: 'social_history_unavailable' });
    }
    // This is the plugin's own Action result, built from its collection and the typed Automation projection.
    rows.push(...(result.items as readonly HistoryRow[]));
    cursor = result.nextCursor;
  } while (cursor);
  return rows;
}

async function readAccounts(host: PluginUiHostApi, signal: AbortSignal): Promise<SocialAccountFacts[]> {
  const { accounts } = await host.executeAction('connectedServices.accounts.list', {}, { signal });
  return accounts.flatMap(({ account }) => {
    const { accountId, service } = account.ref;
    const network = service.localId;
    if (service.pluginId !== SOCIAL_PLUGIN_ID || (network !== 'x' && network !== 'linkedin' && network !== 'bluesky')) return [];
    const name = account.displayName ?? accountId;
    return [{ id: accountId, network, handle: name, displayName: name, reconnectRequired: account.status === 'needs_reauth' }];
  });
}

async function readPostingAccounts(host: PluginUiHostApi, signal: AbortSignal): Promise<SocialAccountFacts[]> {
  const accounts = await readAccounts(host, signal);
  return Promise.all(accounts.map(async account => {
    if (account.reconnectRequired) return account;
    try {
      const info = await host.executeAction(socialRef(SOCIAL_ACTIONS.accountInfo), {
        account: { service: socialRef(account.network), accountId: account.id },
      }, { signal, machineAvailability: 'current' });
      if (!info || typeof info !== 'object' || !('profileUrl' in info) || typeof info.profileUrl !== 'string') return account;
      const facts = info as { profileUrl: string; handle: string; displayName: string; constraints?: Constraints };
      return { ...account, ...facts };
    } catch (error) {
      signal.throwIfAborted();
      return account;
    }
  }));
}

export function useSocialRead<T>(host: PluginUiHostApi, read: (host: PluginUiHostApi, signal: AbortSignal) => Promise<T>) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<PromiseSettledResult<T>>();
  const reload = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void read(host, signal).then(
      value => { if (!signal.aborted) setResult({ status: 'fulfilled', value }); },
      reason => { if (!signal.aborted) setResult({ status: 'rejected', reason }); },
    );
    return () => controller.abort();
  }, [host, read, revision]);
  return [result, reload] as const;
}

export function useSocialData(host: PluginUiHostApi, withPostingFacts = false) {
  const [historyRead, reloadHistory] = useSocialRead(host, readHistory);
  const [accountsRead, reloadAccounts] = useSocialRead(host, withPostingFacts ? readPostingAccounts : readAccounts);
  const retryFailedReads = useCallback(() => {
    if (historyRead?.status === 'rejected') reloadHistory();
    if (accountsRead?.status === 'rejected') reloadAccounts();
  }, [accountsRead, historyRead, reloadAccounts, reloadHistory]);
  const data = useMemo(() => {
    const accounts = accountsRead?.status === 'fulfilled' ? accountsRead.value : [];
    const rows = historyRead?.status === 'fulfilled' ? historyRead.value : [];
    const now = Date.now();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const queue = projectSocialQueue({ accounts, now, timeZone, posts: rows.map(row => {
      const { automation } = row;
      const machineName = automation?.project?.machineId ?? '';
      return {
        ...row, accountId: row.account.accountId, machineName, automationEnabled: automation?.enabled ?? false,
        ...(automation?.missedSchedules?.some(scheduled => scheduled.dueAt === row.scheduledAt)
          ? { occurrence: { state: 'missed' as const, machineName } } : {}),
      };
    }) });
    return { accounts, rows, queue, now, timeZone };
  }, [accountsRead, historyRead]);
  return { ...data, accountsRead, historyRead, retryFailedReads, reloadAccounts, reloadHistory };
}
