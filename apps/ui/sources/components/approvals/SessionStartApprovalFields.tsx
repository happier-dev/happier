import * as React from 'react';
import { describeApprovalConnectedServices } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { APPROVAL_INVOLVEMENT_SETTING_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { MachineAccessClassV1Schema, MachineCustodianV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { resolveNewSessionProjectFilesRequirement } from '@/components/sessions/new/hooks/screenModel/newSessionCreateAdmission';
import { describeProjectFilesCopy, useSessionProjectFilesSource } from '@/components/sessions/new/hooks/screenModel/useSessionProjectFilesSource';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';

import type { ApprovalFieldRow, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

/**
 * What a new Session may use, beside where and what it starts: the computer's access to the person's Account, and the
 * connected accounts, saved secrets and Team credentials the request chose, each by its name. A public read of the
 * request leaves the accounts out; its own person sees them.
 */
export function SessionStartApprovalFields(props: Readonly<{
    request: ApprovalFieldsRequest;
    presentation: ApprovalFieldsPresentation;
    serverId: string | null;
    children: (presentation: ApprovalFieldsPresentation) => React.ReactNode;
}>) {
    const { request, serverId } = props;
    const start = React.useMemo(() => SessionSpawnNewMachineActionInputV2Schema.safeParse(request.actionArgs).data, [request.actionArgs]);
    const { access, accountId, custodian } = React.useMemo(() => {
        const disclosure = readRecord(readRecord(request.preview).requesterCredentialDisclosure);
        return { access: MachineAccessClassV1Schema.safeParse(disclosure.effectiveAccessClass).data,
            accountId: typeof disclosure.accountId === 'string' ? disclosure.accountId : undefined,
            custodian: MachineCustodianV1Schema.safeParse(disclosure.custodian).data };
    }, [request.preview]);
    const machineId = start?.executionTarget?.machineId ?? null;
    const machine = useServerScopedMachineLabel(access === 'restricted' ? serverId : null, machineId);
    const placement = start?.sessionPlacement;
    const { sourceCustodianAccountId, sealedCopySourceMode } = useSessionProjectFilesSource(placement);
    // Whose computer the person's own folder would be copied to; null when this start copies none there.
    const copiesTo = useServerScopedMachine(serverId, machineId, known => {
        // An App that doesn't know that computer has its owner from the request, and can't tell whether the copy would be refused.
        const target = known?.access ? known : custodian
            ? { access: { custodian, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const }, accessClass: access } : null;
        return resolveNewSessionProjectFilesRequirement({ placement, target, accountId, sealedCopySourceMode, reason: null,
            sourceCustodianAccountId: known?.access ? sourceCustodianAccountId : null,
        }).copiesToOwner ? target?.access?.custodian.displayName.trim() ?? '' : null;
    });
    const presentation = React.useMemo((): ApprovalFieldsPresentation => {
        if (!start) return props.presentation;
        const rows: ApprovalFieldRow[] = [];
        const accessNote = [access === 'restricted' && machine ? t('machineRequester.scopedSignIn', { machine }) : null,
            copiesTo === null ? null : describeProjectFilesCopy(copiesTo)].filter(Boolean).join('\n');
        if (access) rows.push({ kind: 'value', path: 'accountAccess', title: t('machineDetailPage.security.accessClassTitle'), lead: true,
            value: t(access === 'restricted' ? 'machineDetailPage.security.accessClassRestricted' : 'machineDetailPage.security.accessClassFull'),
            ...(accessNote ? { note: accessNote } : {}) });
        const accounts = describeApprovalConnectedServices(start.connectedServices) ?? [];
        accounts.forEach(({ value, reference }, index) => {
            if (value) rows.push({ kind: 'value', path: `connectedServices.${index}`, title: t('teams.credentials.source.connectedAccount'), value, reference, lead: true });
        });
        const shared = getActionSpec(SESSION_SPAWN_NEW_ACTION_ID_V1).approvalPresentation?.teamCredentialSources?.(start).resources ?? [];
        shared.forEach(({ resourceId, teamId }, index) => {
            rows.push({ kind: 'value', path: `teamCredentials.${index}`, title: t('artifacts.teamReferences.kinds.teamCredential'), value: resourceId, lead: true,
                reference: { kind: 'teamCredentialResource', id: resourceId, unavailableWithoutName: true } });
            // The Session's own Team already has its row.
            if (teamId && teamId !== start.primaryTeamId) rows.push({ kind: 'value', path: `teamCredentials.${index}.teamId`,
                title: localizeBuiltinInputFieldTitle('Team id'), value: teamId, reference: { kind: 'team', id: teamId }, lead: true });
        });
        if (start.teamCredentialBindings?.length && shared.length === 0) rows.push({ kind: 'value', path: 'teamCredentials',
            title: t('artifacts.teamReferences.kinds.teamCredential'), value: t('common.none'), lead: true });
        // A request that leaves the choice open is not a request without accounts, so it says nothing here.
        if (start.connectedServices !== undefined && accounts.length === 0 && shared.length === 0) rows.push({ kind: 'value', path: 'connectedServices',
            title: t('actionFamilies.connected_services_configuration'), value: t('approvals.connectedAccountsNone'), lead: true });
        // The message can run long, so it stays last and nothing waits unseen beneath it.
        const isMessage = (row: ApprovalFieldRow) => row.path === 'initialInput.text';
        // How much its Agent asks is in the request's own start settings; a start can ask less than the Session that wants it, so they aren't folded away.
        const saysHowMuch = start.startSettings !== undefined && Object.hasOwn(start.startSettings, APPROVAL_INVOLVEMENT_SETTING_ID);
        const asked = props.presentation.rows.flatMap((row): ApprovalFieldRow[] => {
            if (row.kind !== 'value') return [row];
            switch (row.path) {
                case 'startSettings': return [saysHowMuch ? { ...row, lead: true } : row];
                case 'roleId': return [{ ...row, title: t('artifacts.teamReferences.kinds.role'), reference: { kind: 'role', id: row.value } }];
                case 'profileId': return [{ ...row, reference: { kind: 'launchProfile', id: row.value } }];
                // Each variable beside the saved secret that fills it.
                case 'secretReferenceOverlay': return [{ ...row, title: t('artifacts.teamReferences.kinds.savedSecret'), lead: true,
                    entries: Object.entries(start.secretReferenceOverlay?.bindings ?? {}).map(([variable, { ref }]) => ({
                        label: variable, value: ref, depth: 0, reference: { kind: 'savedSecret', id: ref } })) }];
                case 'teamCredentialBindings': return [];
                default: return [row];
            }
        });
        return { ...props.presentation, rows: [...asked.filter(row => !isMessage(row)), ...rows, ...asked.filter(isMessage)] };
    }, [access, copiesTo, machine, props.presentation, start]);
    return props.children(presentation);
}
