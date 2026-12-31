import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { MachineIsolationGetResultV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import type { SessionRetainedCopyFactV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyV1';
import type { SessionRetainedCopyLookupResultV1 } from '@happier-dev/protocol/sessions/creation/sessionRetainedCopyLookupV1';

import { t } from '@/text';
import type { RequesterDisclosureModel } from '@/components/machines/managed/requesterDisclosureNotice';
import type { MachineIsolationPresentationV1, proposeMachineIsolationOutcome } from '@/sync/domains/machines/machineIsolationPolicy';
import type { MachineManagedPresence } from '@/utils/sessions/machinePresenceLine';
import type { ConfiguredSandboxSelection } from './configuredSandboxMachineChoices';
import type { NewSessionLaunchApprovalNoticeState } from '../components/NewSessionLaunchApprovalNotice';
import { describeRemoteWorkspaceOutcome, type RemoteWorkspaceOutcomeProps } from './remoteWorkspacePlacementPresentation';

type PolicyProposal = ReturnType<typeof proposeMachineIsolationOutcome>;
type UnavailableReason = Exclude<MachineIsolationGetResultV1['status'], 'ready'>
    | Extract<NonNullable<PolicyProposal>, { status: 'unavailable' }>['reason'];

export type SessionIsolationOutcomeInput = Readonly<{
    machineName: string | null;
    snapshot: MachineIsolationPresentationV1;
    outcome?: PolicyProposal;
    offline?: boolean;
    /** Why the chosen, reachable Machine refuses a new Session, in the destination owner's words (the picker row's reason). */
    startRefusal?: string;
    workKind?: keyof MachineIsolationPolicyV1['workKinds'];
    managedPresence?: MachineManagedPresence | null;
    placementPreset?: Readonly<{ presetId: string; /** The name the draft holds, until the preset is read. */ name?: string }> | null;
    configuredSandbox?: ConfiguredSandboxSelection;
    remoteWorkspace?: RemoteWorkspaceOutcomeProps | null;
    /** Whether the chosen Machine already holds a copy of this Project; absent where nobody asked. */
    retainedCopyLookup?: SessionRetainedCopyLookupResultV1;
    agentEnvironment?: Readonly<{ text: string; textOnlyReason?: string }>;
    sharedMachine?: Pick<RequesterDisclosureModel, 'owner' | 'machine'>;
    approval?: NewSessionLaunchApprovalNoticeState | null;
    worktree?: Readonly<{ kind: 'new' | 'existing'; name: string }>;
}>;

type RemoteDescription = NonNullable<ReturnType<typeof describeRemoteWorkspaceOutcome>>;

type SpokenOutcome =
    | { kind: 'approval'; approval: NewSessionLaunchApprovalNoticeState }
    | { kind: 'agentEnvironment'; text: string }
    | { kind: 'absent'; text: string; inRemoteWorkspace?: true }
    | { kind: 'offline'; text: string; inRemoteWorkspace?: true }
    | { kind: 'refused'; text: string }
    | { kind: 'directOnce'; machine: string }
    | { kind: 'unavailable'; machine: string; reason: UnavailableReason }
    | { kind: 'remote'; remote: RemoteWorkspaceOutcomeProps; description: RemoteDescription;
        /** Present where a copy may be reused; `fact` stays null until one is found. `otherOutcome` is what `description` says in the other case. */
        existingCopy?: Readonly<{ fact: SessionRetainedCopyFactV1 | null; otherOutcome: string }> }
    | { kind: 'newMachine'; presetId: string; name?: string }
    | { kind: 'sandbox'; machine: string; presetId?: string; fresh: boolean }
    | { kind: 'worktree'; worktree: NonNullable<SessionIsolationOutcomeInput['worktree']> };

export type SessionIsolationOutcome =
    | Readonly<{ speaks: false }>
    | Readonly<{ speaks: true; copy?: RemoteDescription } & SpokenOutcome>;

const QUIET = { speaks: false } as const;

/** The placement controls already name the Machine. Explain what changes the run or needs attention. */
export function describeSessionIsolationOutcome(input: SessionIsolationOutcomeInput): SessionIsolationOutcome {
    const { approval, machineName, managedPresence, remoteWorkspace, placementPreset } = input;
    if (approval) return { speaks: true, kind: 'approval', approval };
    if (input.agentEnvironment) return { speaks: true, kind: 'agentEnvironment', text: input.agentEnvironment.text };

    const machine = remoteWorkspace?.controllerName ?? machineName;
    const absent = managedPresence?.offline;
    if ((remoteWorkspace || !placementPreset) && machine && absent?.state === 'resource_absent') {
        return { speaks: true, kind: 'absent', text: absent.word, ...(remoteWorkspace ? { inRemoteWorkspace: true as const } : {}) };
    }
    const offlineLabel = input.workKind === 'automationsWorkflows'
        ? 'machineDetailPage.offlineBannerTitle' : 'machineDetailPage.isolation.outcome.offline';
    if (remoteWorkspace) {
        if (input.offline) return { speaks: true, kind: 'offline',
            text: t(offlineLabel, { machine: remoteWorkspace.controllerName }), inRemoteWorkspace: true };
        const description = describeRemoteWorkspaceOutcome(remoteWorkspace);
        if (!description) return QUIET;
        if (remoteWorkspace.placement === 'copy') {
            const execution = describeMachineIsolationOutcome(input, remoteWorkspace.controllerName, offlineLabel);
            if (execution.speaks) return { ...execution, copy: description };
        }
        // A sandbox keeps its own copies, and only Copy once goes on in the one the Machine holds.
        const lookup = remoteWorkspace.placement === 'copy' && (remoteWorkspace.copyOptionId ?? 'copy_once') === 'copy_once'
            ? input.retainedCopyLookup : undefined;
        if (!lookup) return { speaks: true, kind: 'remote', remote: remoteWorkspace, description };
        const continuing = describeRemoteWorkspaceOutcome(remoteWorkspace, true) ?? description;
        return lookup.kind === 'copy'
            ? { speaks: true, kind: 'remote', remote: remoteWorkspace, description: continuing,
                existingCopy: { fact: lookup.retainedCopy, otherOutcome: description.text } }
            : { speaks: true, kind: 'remote', remote: remoteWorkspace, description, existingCopy: { fact: null, otherOutcome: continuing.text } };
    }
    return describeMachineIsolationOutcome(input, machineName, offlineLabel);
}

function describeMachineIsolationOutcome(
    input: SessionIsolationOutcomeInput,
    machineName: string | null,
    offlineLabel: 'machineDetailPage.offlineBannerTitle' | 'machineDetailPage.isolation.outcome.offline',
): SessionIsolationOutcome {
    const { snapshot, outcome, placementPreset } = input;
    if (placementPreset) return { speaks: true, kind: 'newMachine', ...placementPreset };
    if (!machineName) return QUIET;
    // Send is off: say why before anything about how it would have run.
    if (input.startRefusal && !input.offline) return { speaks: true, kind: 'refused', text: input.startRefusal };
    if (snapshot.status === 'loading') return QUIET;
    if (snapshot.status !== 'ready') return { speaks: true, kind: 'unavailable', machine: machineName, reason: snapshot.status };
    if (input.offline) return { speaks: true, kind: 'offline', text: t(offlineLabel, { machine: machineName }) };
    if (input.configuredSandbox) {
        return { speaks: true, kind: 'sandbox', machine: machineName, presetId: input.configuredSandbox.presetId,
            fresh: input.configuredSandbox.lifecycle === 'fresh' };
    }
    if (outcome?.status === 'unavailable') return { speaks: true, kind: 'unavailable', machine: machineName, reason: outcome.reason };
    if (outcome?.choice.kind === 'sandbox') {
        return { speaks: true, kind: 'sandbox', machine: machineName, presetId: outcome.configuredSandbox?.presetId,
            fresh: outcome.choice.lifecycle === 'fresh' };
    }
    if (outcome && snapshot.policy.workKinds[outcome.workKind].kind === 'sandbox') {
        return { speaks: true, kind: 'directOnce', machine: machineName };
    }
    if (input.worktree && !input.remoteWorkspace) return { speaks: true, kind: 'worktree', worktree: input.worktree };
    return QUIET;
}
