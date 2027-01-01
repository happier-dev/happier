import * as React from 'react';

import { OFFICE_EDITOR_FORMATS } from '@happier-dev/plugins-office-editor';

import { deriveWorkspaceFileOpenableContentKind } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { useSessionMachineDisplayIdentity } from '@/components/sessions/model/useSessionMachineTarget';
import { OfficeComputerAwayLine } from '@/components/workspaces/files/file/OfficeComputerAway';
import { OfficeComputerChoiceDialog } from '@/components/workspaces/files/file/OfficeComputerChoiceDialog';
import { useOpenKeptOfficeFile } from '@/components/workspaces/files/file/openKeptOfficeFileOnComputer';
import { showOfficeComputerChoice } from '@/components/workspaces/files/file/showOfficeComputerChoice';
import { useOfficeComputerChoice } from '@/components/workspaces/files/file/useOfficeComputerChoice';
import { useCheckoutReachability, type CheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { readArtifactMakerSessionId, readArtifactProvenance } from './artifactBrowserModel';

function isOfficeFile(artifact: DecryptedArtifact): boolean {
    const { body } = artifact;
    if (!body || typeof body !== 'object') return false;
    const { extension, mimeType } = deriveWorkspaceFileOpenableContentKind(artifact.title ?? '', undefined, true, body.mime);
    // Nobody can change a file with macros, so there is no computer to choose for it.
    if (/macroenabled/iu.test(body.mime)) return false;
    // A result can be named without the file's ending; its kept type still says what it is.
    return OFFICE_EDITOR_FORMATS.some(format => extension === `.${format}`
        || mimeType === deriveWorkspaceFileOpenableContentKind(`file.${format}`).mimeType);
}

/** A kept Word, Excel or PowerPoint file reads without the computer it came from; the line offers another one to change it. */
export function ArtifactOfficeComputerAway({ artifact, scope }: Readonly<{ artifact: DecryptedArtifact; scope: ServerAccountScope }>) {
    const office = isOfficeFile(artifact);
    const session = useSessionMachineDisplayIdentity(readArtifactMakerSessionId(artifact) ?? '', scope.serverId);
    const machineId = readArtifactProvenance(artifact)?.machineId ?? session.machineId;
    const machine = React.useMemo(() => office && machineId ? { serverId: scope.serverId, machineId } : null, [office, scope.serverId, machineId]);
    const reachability = useCheckoutReachability(machine);
    return machine && reachability.unreachable
        ? <Away artifact={artifact} scope={scope} machineId={machine.machineId} reachability={reachability} /> : null;
}

function Away({ artifact, scope, machineId, reachability }: Readonly<{
    artifact: DecryptedArtifact; scope: ServerAccountScope; machineId: string; reachability: CheckoutReachability;
}>) {
    const computers = useOfficeComputerChoice({ scope, away: machineId });
    return <OfficeComputerAwayLine kept reachability={reachability} onChooseComputer={computers.length > 0 ? () => {
        showOfficeComputerChoice(ArtifactOfficeComputerChoice, { artifact, scope, computers,
            away: { name: reachability.machineName, lastSeenAt: reachability.runtime.lastSeenAt } });
    } : undefined} />;
}

function ArtifactOfficeComputerChoice({ artifact, scope, ...props }: Omit<React.ComponentProps<typeof OfficeComputerChoiceDialog>, 'onUse' | 'busy' | 'problem'>
    & Readonly<{ artifact: DecryptedArtifact; scope: ServerAccountScope }>) {
    const opening = useOpenKeptOfficeFile(props.onClose);
    return <OfficeComputerChoiceDialog {...props} busy={opening.busy} problem={opening.problem} onUse={machineId => {
        void opening.open({ scope, machineId, artifactId: artifact.id, label: artifact.title || t('artifacts.untitled') });
    }} />;
}
