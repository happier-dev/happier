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
  const homeDirOf = React.useCallback((next: DeploymentCheckoutLocationRequest) => lifetime
    ? resolveServerScopedMachine(storage.getState(), lifetime.scope.serverId, next.input.machineId)?.metadata?.homeDir
    : undefined, [lifetime]);
  const chooseLocation = React.useCallback((next: DeploymentCheckoutLocationRequest) =>
    new Promise<OpenProjectInputV1 | null>(resolve => {
      if (!lifetime?.isCurrent()) { resolve(null); return; }
      resolveLocation.current = resolve;
      // A sibling of the taken folder is offered, so one press continues (R6 D15); the person can still type another.
      setDestination(suggestDeploymentCheckoutPath(deploymentCheckoutOccupiedPath(next, homeDirOf(next))));
      setRequest(next);
    }), [lifetime, homeDirOf]);
  React.useEffect(() => {
    const retirement = lifetime?.onRetire(() => answer(null));
    return () => {
      retirement?.dispose();
      resolveLocation.current?.(null);
      resolveLocation.current = null;
    };
  }, [lifetime, answer]);
  const homeDir = request ? homeDirOf(request) : undefined;
  const input = request ? buildProjectOpenInput({ ...request.input, editing: { destination } }, [], homeDir) : null;
  const taken = request ? deploymentCheckoutOccupiedPath(request, homeDir) : null;
  // The taken folder stays named while the field holds the offered sibling, a path that cannot be used, or the taken one;
  // a usable path of the person's own ends the conflict.
  const typed = request && input ? deploymentCheckoutOccupiedPath({ ...request, input }, homeDir) : null;
  const occupied = !input || typed === taken || destination === suggestDeploymentCheckoutPath(taken) ? taken : null;
  return { request, destination, setDestination, input, occupied, chooseLocation, answer };
}

/** A free-looking sibling of the taken folder (`~/src/app` → `~/src/app-2`); the clone still refuses one that is taken. */
function suggestDeploymentCheckoutPath(occupied: string | null): string {
  return occupied ? `${occupied}-2` : '';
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
      subtitle={occupied ? `${occupied} · ${t('projects.open.destinationExists')}` : undefined}
      rightElement={<FieldTextInput testID="project-deployments.draft.checkoutLocation" accessibilityLabel={title}
        autoCapitalize="none" value={destination} onChangeText={onChange} />} />
  </ItemGroup>;
}
