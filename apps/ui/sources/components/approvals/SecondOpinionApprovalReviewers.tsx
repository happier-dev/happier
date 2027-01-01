import * as React from 'react';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DiscussionSecondOpinionStartInputV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { prepareSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { projectSessionStartPresetV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';

import { useRoleCatalogEntryValue, useRoleDisplayName } from '@/components/roles/catalog/useRoleCatalog';
import { resolveModelParticipantDisplay } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { describeStartAccount, SessionStartFact } from '@/components/sessions/new/SessionStartFacts';
import { useSessionStartPreviews } from '@/components/sessions/new/useSessionStartPreviews';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

type Selection = Exclude<AuthoredExecutableParticipantSelectionV1, { kind: 'session' }>;
type PreviewRows = Parameters<typeof useSessionStartPreviews>[1];

function readRouting(rawKey: string) {
    const key = readBackendTargetKeyV2(rawKey);
    const target = key && parseBackendTargetKeyV2(key);
    return key && target && target.kind === 'agent' ? { key, target } : undefined;
}

export function SecondOpinionApprovalReviewers({ actionArgs, serverId }: Readonly<{ actionArgs: unknown; serverId: string }>) {
    const reviewers = React.useMemo(() => DiscussionSecondOpinionStartInputV1Schema.safeParse(actionArgs).data?.reviewers, [actionArgs]);
    const needsStart = reviewers?.some(({ selection }) => selection.kind !== 'session') ?? false;
    const { binding } = useServerCredentialAccountScopeBinding(needsStart ? serverId : null);
    const severalStarts = (reviewers?.filter(({ selection }) => selection.kind !== 'session').length ?? 0) > 1;
    return reviewers?.map(({ selection, participantSlotId }, index) => {
        if (selection.kind === 'session') return null;
        const { machineId } = (selection.kind === 'model' ? selection.launch : selection.placement).executionTarget;
        return <Reviewer key={participantSlotId ?? index} binding={binding} serverId={serverId}
            selection={selection} machineId={machineId} severalStarts={severalStarts} />;
    }) ?? null;
}

function Reviewer({ binding, serverId, selection, machineId, severalStarts }: Readonly<{
    binding: ServerAccountScopeLifetime | null; serverId: string; selection: Selection;
    machineId: string; severalStarts: boolean;
}>) {
    const choice = selection.kind === 'agent' ? selection.choice : null;
    const presetId = choice?.kind === 'preset' ? choice.presetId : null;
    const builtIn = presetId ? readBuiltInSessionPreset(presetId) : undefined;
    const catalog = useHomeAiLaunchProfileCatalog(binding?.scope ?? null, presetId, Boolean(presetId && !builtIn));
    const preset = builtIn ?? catalog.profiles.find(profile => profile.id === presetId);
    const startsAs = React.useMemo(() => preset && projectSessionStartPresetV1(preset).startsAs, [preset]);
    const roleId = choice?.kind === 'role' ? choice.roleId : startsAs?.kind === 'role' ? startsAs.roleId : null;
    const role = useRoleCatalogEntryValue(roleId, roleId ? serverId : null, Boolean(roleId), binding ?? undefined)?.role;
    const name = useRoleDisplayName(severalStarts && choice?.kind === 'role' ? choice.roleId : null, undefined, serverId, binding ?? undefined);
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
    const row = rows[0];
    const display = row && resolveModelParticipantDisplay({ agentIdentity: row.target.identity,
        modelId: start?.input?.modelSelection?.ref.modelId ?? start?.input?.configuration?.model.value ?? undefined });
    const account = start?.preview.account;
    const payer = account?.kind === 'ownSignIn'
        ? { label: t('connectedServices.authChip.popoverTitle'), value: t('connectedServices.authModal.nativeAuthTitle') }
        : account && describeStartAccount(account);
    // Starts and asks already names the selection, computer and any explicitly chosen model.
    const title = severalStarts && (selection.kind === 'model' ? selection.launch.title : choice?.kind === 'preset' ? choice.presetName : name);
    const resolved = selection.kind === 'agent' && display ? [display.agentLabel, start?.input && display.modelLabel] : [];
    const detail = [title, ...resolved].filter(Boolean).join(' · ');
    return <>
        {detail && <Text variant="meta">{detail}</Text>}
        {payer && <SessionStartFact label={payer.label}><Text variant="meta">{payer.value}</Text></SessionStartFact>}
    </>;
}
