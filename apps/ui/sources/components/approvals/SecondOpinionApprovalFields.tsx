import * as React from 'react';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DiscussionSecondOpinionStartInputV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { prepareSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { projectSessionStartPresetV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';

import { useRoleCatalogEntryValue } from '@/components/roles/catalog/useRoleCatalog';
import { resolveModelParticipantDisplay } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { describeStartAccount } from '@/components/sessions/new/SessionStartFacts';
import { useSessionStartPreviews } from '@/components/sessions/new/useSessionStartPreviews';
import { readSessionListDisplayModelId } from '@/components/sessions/shell/sessionListRowViewModels';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import type { ApprovalFieldRow, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';
import { useApprovalSessionReading } from './useApprovalSessionReading';

type Selection = AuthoredExecutableParticipantSelectionV1;
type PreviewRows = Parameters<typeof useSessionStartPreviews>[1];
type Entries = NonNullable<Extract<ApprovalFieldRow, { kind: 'value' }>['entries']>;
type Render = (presentation: ApprovalFieldsPresentation) => React.ReactNode;
type ReviewerProps<TSelection> = Readonly<{
    selection: TSelection;
    /** Its place among the reviewers of its own row. */
    index: number;
    presentation: ApprovalFieldsPresentation;
    serverId: string | null;
    children: Render;
}>;

const readHomeDir = (machine: Machine | null) => machine?.metadata?.homeDir ?? null;

function readRouting(rawKey: string) {
    const key = readBackendTargetKeyV2(rawKey);
    const target = key && parseBackendTargetKeyV2(key);
    return key && target && target.kind === 'agent' ? { key, target } : undefined;
}

const fact = (label: string, value: string | null | undefined): Entries => value
    ? [{ label: localizeBuiltinInputFieldTitle(label), value, depth: 1 }] : [];

/** Each reviewer is one top-level entry of its row with its own facts beneath it; the numbers of a list say nothing. */
function describeReviewer(presentation: ApprovalFieldsPresentation, path: string, index: number,
    describe: (who: Entries[number], facts: Entries) => Entries): ApprovalFieldsPresentation {
    return { ...presentation, rows: presentation.rows.map((row): ApprovalFieldRow => {
        if (row.kind !== 'value' || row.path !== path || !row.entries) return row;
        const starts = row.entries.flatMap((entry, at) => entry.depth === 0 ? [at] : []);
        const start = starts[index];
        if (start === undefined) return row;
        const end = starts[index + 1] ?? row.entries.length;
        return { ...row, entries: [...row.entries.slice(0, start),
            ...describe(row.entries[start]!, row.entries.slice(start + 1, end)), ...row.entries.slice(end)] };
    }) };
}

/**
 * Who a second opinion asks, completed with what only this device can read: the Agent and model a Preset or Role
 * starts, who pays, where a running Session works, and the folder as its computer's person reads it. Without a
 * `serverId` nothing is read and the request's own facts stay.
 */
export function SecondOpinionApprovalFields(props: Readonly<{
    request: ApprovalFieldsRequest;
    presentation: ApprovalFieldsPresentation;
    serverId: string | null;
    children: Render;
}>) {
    const { request, serverId } = props;
    const selections = React.useMemo(() => DiscussionSecondOpinionStartInputV1Schema.safeParse(request.actionArgs).data
        ?.reviewers.map(({ selection }) => selection) ?? [], [request.actionArgs]);
    const { binding } = useServerCredentialAccountScopeBinding(selections.some(({ kind }) => kind !== 'session') ? serverId : null);
    const render = selections.reduceRight<Render>((children, selection, position) => {
        const index = selections.slice(0, position).filter(({ kind }) => (kind === 'session') === (selection.kind === 'session')).length;
        return presentation => selection.kind === 'session'
            ? <AskedSession selection={selection} index={index} presentation={presentation} serverId={serverId}>{children}</AskedSession>
            : <StartedReviewer selection={selection} index={index} presentation={presentation} serverId={serverId} binding={binding}>{children}</StartedReviewer>;
    }, props.children);
    return <>{render(props.presentation)}</>;
}

/** A running Session reads by its title, with the Agent, model, computer and folder it already works with. */
function AskedSession({ selection, index, presentation, serverId, children }: ReviewerProps<Extract<Selection, { kind: 'session' }>>) {
    const { session, name, machineId } = useApprovalSessionReading(serverId, serverId ? selection.session.sessionId : '');
    const described = React.useMemo(() => describeReviewer(presentation, 'reviewerSessions', index, (who, facts) => {
        const asked = { ...who, label: 'Session' };
        // What this device may not show of a Session has no name either.
        const metadata = session && name ? readSessionOwnerMetadataView(session) : null;
        if (!session || !metadata) return [asked, ...facts];
        const routing = session.agentTargetKey ? readRouting(session.agentTargetKey) : undefined;
        const modelId = readSessionListDisplayModelId(session);
        const display = routing && resolveModelParticipantDisplay({ agentIdentity: routing.target.identity, modelId: modelId ?? undefined });
        return [asked, ...facts, ...fact('Agent', display?.agentLabel), ...fact('Model', modelId && display?.modelLabel),
            ...(machineId ? [{ label: 'Computer', value: machineId, depth: 1,
                reference: { kind: 'machine' as const, id: machineId, unavailableWithoutName: true as const } }] : []),
            ...fact('Folder', metadata.path && formatPathRelativeToHome(metadata.path, metadata.homeDir))];
    }), [index, machineId, name, presentation, session]);
    return <>{children(described)}</>;
}

function StartedReviewer({ selection, index, presentation, serverId, binding, children }: ReviewerProps<Exclude<Selection, { kind: 'session' }>>
    & Readonly<{ binding: ServerAccountScopeLifetime | null }>) {
    const place = selection.kind === 'model' ? selection.launch : selection.placement;
    const { machineId } = place.executionTarget;
    const path = place.directory.kind === 'path' ? place.directory.path : null;
    const homeDir = useServerScopedMachine(serverId, serverId ? machineId : null, readHomeDir);
    const choice = selection.kind === 'agent' ? selection.choice : null;
    const presetId = choice?.kind === 'preset' ? choice.presetId : null;
    const builtIn = presetId ? readBuiltInSessionPreset(presetId) : undefined;
    const catalog = useHomeAiLaunchProfileCatalog(binding?.scope ?? null, presetId, Boolean(binding && presetId && !builtIn));
    const preset = builtIn ?? catalog.profiles.find(profile => profile.id === presetId);
    const startsAs = React.useMemo(() => preset && projectSessionStartPresetV1(preset).startsAs, [preset]);
    const roleId = choice?.kind === 'role' ? choice.roleId : startsAs?.kind === 'role' ? startsAs.roleId : null;
    const role = useRoleCatalogEntryValue(roleId, roleId ? serverId : null, Boolean(binding && roleId), binding ?? undefined)?.role;
    const rows = React.useMemo<PreviewRows>(() => {
        const computer = { id: machineId, name: null };
        if (selection.kind === 'model') {
            const target = selection.launch.agentTarget;
            const display = resolveModelParticipantDisplay({ agentIdentity: target.identity });
            return [{ id: 'reviewer', target, agentName: display.agentLabel, computer, input: selection.launch }];
        }
        if ((presetId && !preset && !builtIn) || (roleId && !role)) return [];
        const fallback = selection.presetEngineFallback;
        const parent = fallback && readRouting(fallback.agentTargetKey);
        const documents = { preset, role, parent: parent && { agentTarget: parent.target, modelSelection: fallback?.modelSelection } };
        const prepared = prepareSessionSpawnStartV1(selection.placement, { documents, routingFor: readRouting, managed: {}, deferredRouting: true });
        const target = prepared.ok ? prepared.agentTarget : undefined;
        if (!prepared.ok || target?.kind !== 'agent') return [];
        const display = resolveModelParticipantDisplay({ agentIdentity: target.identity });
        return [{ id: 'reviewer', target, agentName: display.agentLabel, computer, documents, prepared }];
    }, [selection, machineId, presetId, preset, builtIn, roleId, role]);
    const start = useSessionStartPreviews(binding?.scope ?? null, rows).get('reviewer');
    const target = rows[0]?.target;
    const described = React.useMemo(() => describeReviewer(presentation, 'reviewers', index, (who, facts) => {
        // A plain Agent start already names its Agent and its chosen model in the request.
        const display = choice && target ? resolveModelParticipantDisplay({ agentIdentity: target.identity,
            modelId: start?.input?.modelSelection?.ref.modelId ?? start?.input?.configuration?.model.value ?? undefined }) : null;
        const account = start?.preview.account;
        const payer = account?.kind === 'ownSignIn'
            ? { label: t('connectedServices.authChip.popoverTitle'), value: t('connectedServices.authModal.nativeAuthTitle') }
            : account && describeStartAccount(account);
        const folder = path === null ? null : formatPathRelativeToHome(path, homeDir);
        return [who, ...fact('Agent', display?.agentLabel), ...fact('Model', start?.input && display?.modelLabel),
            ...facts.flatMap((entry): Entries => folder !== null && folder !== path && entry.depth === 1 && !entry.reference && entry.value === path
                // The exact path stays in Technical details.
                ? [{ ...entry, value: folder }, { ...entry, technical: true }] : [entry]),
            ...(payer ? [{ ...payer, depth: 1 }] : [])];
    }), [choice, homeDir, index, path, presentation, start, target]);
    return <>{children(described)}</>;
}
