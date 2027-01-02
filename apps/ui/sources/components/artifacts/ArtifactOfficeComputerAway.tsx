import * as React from 'react';

import { OFFICE_EDITOR_FORMATS } from '@happier-dev/plugins-office-editor';

import { deriveWorkspaceFileOpenableContentKind } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { useSessionMachineDisplayIdentity } from '@/components/sessions/model/useSessionMachineTarget';
import { OfficeComputerAwayLine } from '@/components/workspaces/files/file/OfficeComputerAway';
import { OfficeComputerChoiceDialog } from '@/components/workspaces/files/file/OfficeComputerChoiceDialog';
import { useOpenKeptOfficeFile, type KeptOfficeFileSelection } from '@/components/workspaces/files/file/openKeptOfficeFileOnComputer';
import { showOfficeComputerChoice } from '@/components/workspaces/files/file/showOfficeComputerChoice';
import { useOfficeComputerChoice } from '@/components/workspaces/files/file/useOfficeComputerChoice';
import { useCheckoutReachability, type CheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useArtifactConnectedEditor } from './ArtifactConnectedEditor';
import { readArtifactMakerSessionId, readArtifactProvenance } from './artifactBrowserModel';

/** Which Office file a kept one is, for those a person can change. */
export function readArtifactOfficeFormat(artifact: DecryptedArtifact): (typeof OFFICE_EDITOR_FORMATS)[number] | null {
    const { body } = artifact;
    if (!body || typeof body !== 'object') return null;
    const { extension, mimeType } = deriveWorkspaceFileOpenableContentKind(artifact.title ?? '', undefined, true, body.mime);
    // Nobody can change a file with macros, so there is no computer to choose for it.
    if (/macroenabled/iu.test(body.mime)) return null;
    // A result can be named without the file's ending; its kept type still says what it is.
    return OFFICE_EDITOR_FORMATS.find(format => extension === `.${format}`
        || mimeType === deriveWorkspaceFileOpenableContentKind(`file.${format}`).mimeType) ?? null;
}

/** A kept Word, Excel or PowerPoint file reads without the computer it came from; the line offers another one to change it. */
export function ArtifactOfficeComputerAway({ artifact, scope, readSelection }: Readonly<{
    artifact: DecryptedArtifact; scope: ServerAccountScope; readSelection?: () => KeptOfficeFileSelection | null;
}>) {
    const office = readArtifactOfficeFormat(artifact) !== null;
    const session = useSessionMachineDisplayIdentity(readArtifactMakerSessionId(artifact) ?? '', scope.serverId);
    const machineId = readArtifactProvenance(artifact)?.machineId ?? session.machineId;
    const machine = React.useMemo(() => office && machineId ? { serverId: scope.serverId, machineId } : null, [office, scope.serverId, machineId]);
    const reachability = useCheckoutReachability(machine);
    const { offMachineId } = useArtifactConnectedEditor();
    const ownMachine = React.useMemo(() => offMachineId ? { serverId: scope.serverId, machineId: offMachineId } : null, [offMachineId, scope.serverId]);
    const ownReachability = useCheckoutReachability(ownMachine);
    if (machine && reachability.unreachable) return <Away artifact={artifact} scope={scope} machineId={machine.machineId} reachability={reachability} readSelection={readSelection} />;
    // The file's computer answers, but it isn't the person's: their own editor needs one of theirs.
    return ownMachine && ownReachability.unreachable ? <OfficeComputerAwayLine kept reachability={ownReachability} /> : null;
}

function Away({ artifact, scope, machineId, reachability, readSelection }: Readonly<{
    artifact: DecryptedArtifact; scope: ServerAccountScope; machineId: string; reachability: CheckoutReachability;
    readSelection?: () => KeptOfficeFileSelection | null;
}>) {
    const computers = useOfficeComputerChoice({ scope, away: machineId });
    return <OfficeComputerAwayLine kept reachability={reachability} onChooseComputer={computers.length > 0 ? () => {
        showOfficeComputerChoice(ArtifactOfficeComputerChoice, { artifact, scope, computers, selection: readSelection?.() ?? null,
            away: { name: reachability.machineName, lastSeenAt: reachability.runtime.lastSeenAt } });
    } : undefined} />;
}

function ArtifactOfficeComputerChoice({ artifact, scope, selection, ...props }: Omit<React.ComponentProps<typeof OfficeComputerChoiceDialog>, 'onUse' | 'busy' | 'problem'>
    & Readonly<{ artifact: DecryptedArtifact; scope: ServerAccountScope; selection: KeptOfficeFileSelection | null }>) {
    const opening = useOpenKeptOfficeFile(props.onClose);
    return <OfficeComputerChoiceDialog {...props} busy={opening.busy} problem={opening.problem} onUse={machineId => {
        void opening.open({ scope, machineId, artifactId: artifact.id, label: artifact.title || t('artifacts.untitled'), selection });
    }} />;
}
