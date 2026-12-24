import * as React from 'react';
import { usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { TriageListInstancesResultV1Schema, type TriageConfigureSourceOfferV1 } from '@happier-dev/triage-protocol/v1';

import { readTriageSourceConnectionV1 } from '../shell/configureSources.js';
import type { TriageMountedConfiguredSourcesV1 } from './useTriageConfiguredSources.js';

/**
 * One press on Connect, for every source and both places that offer it.
 *
 * With no account of the source's plugin yet, the press opens the connect sheet; the account it returns is
 * added with everything the source reaches, and the person stays where they pressed. The source's own page
 * takes every other case: an account is already there, so the choice is which account and what to include, or
 * the new account needs something only that page can say (it reaches nothing, or could not be read).
 */
export function useConnectTriageSource(input: Readonly<{
  add: TriageMountedConfiguredSourcesV1['add'];
  openSettings: (offer: TriageConfigureSourceOfferV1) => Promise<void>;
  onAdded: () => void;
}>): Readonly<{ connect: (offer: TriageConfigureSourceOfferV1) => Promise<void>; connecting: TriageConfigureSourceOfferV1 | null }> {
  const { add, openSettings, onAdded } = input;
  const hostApi = usePluginHostApi();
  const { targetedContributions } = useSurfaceContext();
  const [connecting, setConnecting] = React.useState<TriageConfigureSourceOfferV1 | null>(null);
  const running = React.useRef(false);

  const connect = React.useCallback(async (offer: TriageConfigureSourceOfferV1): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setConnecting(offer);
    try {
      if (await connectAndAdd() === 'settings') await openSettings(offer);
    } finally {
      running.current = false;
      setConnecting(null);
    }

    async function connectAndAdd(): Promise<'settled' | 'settings'> {
      const connection = hostApi.version().methods.includes('openConnectedAccounts')
        ? readTriageSourceConnectionV1(targetedContributions, offer) : null;
      if (connection === null) return 'settings';
      try {
        const { accounts } = await hostApi.executeAction('connectedServices.accounts.list', {});
        if (accounts.some(({ account }) => account.ref.service.pluginId === offer.destination.pluginId)) return 'settings';
        const connected = await hostApi.openConnectedAccounts({
          purpose: { consumer: connection.listInstances, purpose: connection.purpose },
        });
        if (connected?.kind !== 'connected' && connected?.kind !== 'selected') return 'settled';
        const listed = TriageListInstancesResultV1Schema.parse(await hostApi.executeAction(connection.listInstances, { v: 1 }));
        const drafts = listed.kind === 'failed' ? [] : listed.candidates.filter(({ binding }) => (
          'account' in binding && pluginJsonValuesEqual(binding.account, connected.account)));
        if (drafts.length === 0 || !await add(connection.source, connection.purpose, drafts)) return 'settings';
        onAdded();
        return 'settled';
      } catch {
        // An older host, an unreadable account list or an unreachable source: the page that explains each of them.
        return 'settings';
      }
    }
  }, [add, hostApi, onAdded, openSettings, targetedContributions]);

  return { connect, connecting };
}
