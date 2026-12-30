import * as React from 'react';

import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { buildComposerEntityReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** A kept result goes to the chosen computer as the first words of a message there; the person writes what to change. */
export async function openKeptOfficeFileOnComputer(input: Readonly<{
    scope: ServerAccountScope; machineId: string; artifactId: string; label: string;
}>): Promise<boolean> {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areServerAccountScopesEqual(lifetime.scope, input.scope)) return false;
    const selection = buildComposerEntityReferenceSelection('artifact', input.artifactId, input.label);
    const outcome = await openOrdinaryNewSessionSeed({
        seed: { placement: { kind: 'exactTarget', serverId: input.scope.serverId, machineId: input.machineId } },
        media: { status: 'admitted', drafts: [], items: [{ reference: { ...selection.payload, payload: selection.payload } }] },
        scope: lifetime.scope, isCurrent: lifetime.isCurrent,
    });
    return outcome.kind === 'opened';
}

/** The choice window closes once the message stands ready; when it can't, it stays and says so. */
export function useOpenKeptOfficeFile(onOpened: () => void) {
    const [state, setState] = React.useState<'idle' | 'opening' | 'failed'>('idle');
    const open = async (input: Parameters<typeof openKeptOfficeFileOnComputer>[0]) => {
        setState('opening');
        const done = await openKeptOfficeFileOnComputer(input).catch(() => false);
        if (done) onOpened();
        setState(done ? 'idle' : 'failed');
    };
    return { open, busy: state === 'opening', problem: state === 'failed' ? t('errors.operationFailed') : null };
}
