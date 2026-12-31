import * as React from 'react';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { useUnistyles } from 'react-native-unistyles';

import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';

const KIND_ICONS = { software: 'terminal', account: 'key', mcp: 'plug', channel: 'paper-plane' } as const;

/** The service a template's account need names, whichever released spelling it uses. */
export const accountServiceIdentity = (serviceId: string) =>
  parseQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceKey(serviceId));

/** What a Bot needs, by its own mark: the service's brand for an account, otherwise the glyph of its kind. */
export function SetupNeedMark(props: Readonly<{ kind: keyof typeof KIND_ICONS; serviceId?: string; size: 'inline' | 'column' | 'page' }>) {
  const { theme } = useUnistyles();
  const service = props.kind === 'account' && props.serviceId ? accountServiceIdentity(props.serviceId) : null;
  if (service) return <ConnectedServiceMark legacyServiceId={null} service={service} size={props.size} />;
  return <Icon name={KIND_ICONS[props.kind]} size={props.size === 'inline' ? ICON_SIZE.sm : props.size === 'page' ? ICON_SIZE.xl : ICON_SIZE.md} color={theme.colors.text.secondary} />;
}
