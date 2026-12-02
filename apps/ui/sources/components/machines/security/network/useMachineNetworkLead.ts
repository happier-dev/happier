import * as React from 'react';

import type { MachinePageLead } from '@/components/machines/page/MachineTabSubHead';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import {
  presentNetworkHeadline, presentNetworkRowFacts, resolveMachineNetworkProviderTitle, type MachineNetworkFacts, type MachineNetworkHeadline, type MachineNetworkProviderTitle, type MachineNetworkRowFacts,
} from './networkSurface';
import { useMachineNetworkFacts } from './useMachineNetworkFacts';

const resolveBuiltinProviderTitle: MachineNetworkProviderTitle = (provider) =>
  resolveMachineNetworkProviderTitle(provider, undefined, undefined);

type NetworkRowInput = Readonly<{
  serverId: string; machineId: string; machineName: string; enabled: boolean; needsManage: boolean;
}>;

/**
 * The Security tab's Network row: passive pushed fields only while `page == null`.
 * Never demands deployment inventory, domains, or daemon projection catalogs until the Network page opens.
 */
export function useMachineNetworkRowFacts(input: NetworkRowInput): MachineNetworkRowFacts | null {
  const facts = useMachineNetworkFacts({ ...input, enabled: input.enabled && !input.needsManage });
  const { posture, observation, access } = facts;
  const rowFacts = React.useMemo(
    (): MachineNetworkFacts => ({ posture, selections: null, observation, access }),
    [posture, observation, access],
  );
  return React.useMemo(
    () => (input.needsManage ? null : presentNetworkRowFacts(rowFacts, resolveBuiltinProviderTitle)),
    [rowFacts, input.needsManage],
  );
}

/** Derive the Network page's lead directly from an already-mounted Network observation tree. */
export function deriveMachineNetworkLead(input: Readonly<{
  facts: MachineNetworkFacts;
  providerTitle: MachineNetworkProviderTitle;
  machineName: string;
  needsManage: boolean;
}>): MachinePageLead | null {
  if (input.needsManage) return null;
  const headline = presentNetworkHeadline(input.facts, input.providerTitle);
  return headline ? describeNetworkHeadline(headline, input.machineName) : null;
}

/**
 * The Security tab's Network row: the same headline without the Machine's name, which the section already says
 * (lab `security/over`: "Open to the internet on 22, 80 and 443 · SSH from anywhere …"), then Happier's firewall.
 * Unknown stays unknown: no observation says "not checked", and an unanswered exposure never reads as closed.
 * `null` (a Use grantee) says nothing.
 */
export function describeNetworkRowSummary(row: MachineNetworkRowFacts | null): string | undefined {
  if (!row) return undefined;
  if (!row.observed) return t('machineDetailPage.network.rowNotChecked');
  const { headline } = row;
  const exposure = !headline
    ? t(row.sshClosed ? 'machineDetailPage.network.rowSshClosed' : 'machineDetailPage.network.rowUnknown')
    : headline.kind === 'closed' ? t('machineDetailPage.network.rowClosed')
      : headline.ports && headline.ports.length > 0
        ? t('machineDetailPage.network.rowOpenOn', { ports: joinList(headline.ports.map(String)) })
        : t('machineDetailPage.network.rowOpen');
  const detail = headline ? describeNetworkHeadline(headline, '').detail : null;
  const firewall = row.firewall === 'present' ? t('machineDetailPage.network.rowFirewallOn')
    : row.firewall === 'absent' ? t('machineDetailPage.network.rowFirewallOff')
      : row.firewall === 'unreadable' ? t('machineDetailPage.network.rowFirewallUnread') : null;
  return [exposure, detail, firewall].filter(Boolean).join(' · ');
}

export function describeNetworkHeadline(headline: MachineNetworkHeadline, machine: string): MachinePageLead {
  if (headline.kind === 'closed') {
    return {
      statement: t('machineDetailPage.network.headlineClosed', { machine }),
      detail: headline.services ? t('machineDetailPage.network.headlineTunnel', { provider: headline.services }) : null,
    };
  }
  const statement = headline.ports && headline.ports.length > 0
    ? t('machineDetailPage.network.headlineOpenOn', { machine, ports: joinList(headline.ports.map(String)) })
    : t('machineDetailPage.network.headlineOpen', { machine });
  const detail = headline.ssh
    ? headline.services
      ? t('machineDetailPage.network.headlineSshAndServices', { provider: headline.services })
      : null
    : headline.services ? t('machineDetailPage.network.headlineServices', { provider: headline.services }) : null;
  return { statement, detail };
}
