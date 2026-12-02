import * as React from 'react';
import type { OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import { buildProjectOpenInput } from '../activation/projectOpenChoices';
import type { DeploymentCheckoutLocationRequest } from './prepareDeploymentSourceCheckout';

/** Replaces the destination of the refused clone while keeping its Source and Machine. */
export function useDeploymentCheckoutLocation(lifetime: ServerAccountScopeLifetime | null) {
  const [request, setRequest] = React.useState<DeploymentCheckoutLocationRequest | null>(null);
  const [destination, setDestination] = React.useState('');
  const resolveLocation = React.useRef<((input: OpenProjectInputV1 | null) => void) | null>(null);
  const answer = React.useCallback((input: OpenProjectInputV1 | null) => {
    const resolve = resolveLocation.current;
    resolveLocation.current = null;
    setRequest(null);
    resolve?.(input);
  }, []);
  const chooseLocation = React.useCallback((next: DeploymentCheckoutLocationRequest) =>
    new Promise<OpenProjectInputV1 | null>(resolve => {
      if (!lifetime?.isCurrent()) { resolve(null); return; }
      resolveLocation.current = resolve;
      setDestination('');
      setRequest(next);
    }), [lifetime]);
  React.useEffect(() => {
    const retirement = lifetime?.onRetire(() => answer(null));
    return () => {
      retirement?.dispose();
      resolveLocation.current?.(null);
      resolveLocation.current = null;
    };
  }, [lifetime, answer]);
  const homeDir = request && lifetime
    ? resolveServerScopedMachine(storage.getState(), lifetime.scope.serverId, request.input.machineId)?.metadata?.homeDir
    : undefined;
  const input = request ? buildProjectOpenInput({ ...request.input, editing: { destination } }, [], homeDir) : null;
  const occupied = request ? deploymentCheckoutOccupiedPath(request, homeDir) : null;
  return { request, destination, setDestination, input, occupied, chooseLocation, answer };
}

/** The folder the refused clone found taken, as that Machine's home reads it (`~/src/app`). */
export function deploymentCheckoutOccupiedPath(request: DeploymentCheckoutLocationRequest, homeDir: string | null | undefined) {
  const refused = request.input.materialization.kind === 'clone' ? request.input.materialization : null;
  if (!refused) return null;
  const parent = refused.destinationParentPath.replace(/[\\/]+$/u, '');
  // A Windows parent keeps its own separator.
  const separator = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  return formatPathRelativeToHome(`${parent}${separator}${refused.destinationDirectoryName}`, homeDir);
}

export function DeploymentCheckoutLocation({ request, destination, occupied, onChange, continuation }: Readonly<{
  request: DeploymentCheckoutLocationRequest;
  destination: string;
  /** The taken folder, named in the row itself so a phone says why too (R5 E4). */
  occupied: string | null;
  onChange: (path: string) => void;
  continuation?: string;
}>) {
  const title = t('projects.open.cloneInto');
  return <ItemGroup title={request.title} description={continuation}>
    <Item title={title} accessoryLayout="adaptive" showChevron={false} testID="project-deployments.draft.checkoutLocation.row"
      subtitle={occupied ? `${occupied} · ${t('projects.open.destinationExists')}` : t('projects.open.destinationExists')}
      rightElement={<FieldTextInput testID="project-deployments.draft.checkoutLocation" accessibilityLabel={title}
        autoCapitalize="none" value={destination} onChangeText={onChange} />} />
  </ItemGroup>;
}
