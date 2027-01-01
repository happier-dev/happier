import * as React from 'react';
import { describeApprovalConnectedServices } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { APPROVAL_INVOLVEMENT_SETTING_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { MachineAccessClassV1Schema, MachineCustodianV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { resolveNewSessionProjectFilesRequirement } from '@/components/sessions/new/hooks/screenModel/newSessionCreateAdmission';
import { describeProjectFilesCopy, useSessionProjectFilesSource } from '@/components/sessions/new/hooks/screenModel/useSessionProjectFilesSource';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

import type { ApprovalFieldRow, ApprovalFieldsPresentation, ApprovalFieldsRequest } from './approvalFieldRows';

/**
 * What a new Session may use, beside where and what it starts: the computer's access to the person's Account, and the
 * connected accounts the request chose. A public read of the request leaves the accounts out; its own person sees them.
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
        // A request that leaves the choice open is not a request without accounts, so it says nothing here.
        if (start.connectedServices !== undefined && accounts.length === 0) rows.push({ kind: 'value', path: 'connectedServices',
            title: t('actionFamilies.connected_services_configuration'), value: t('approvals.connectedAccountsNone'), lead: true });
        // The message can run long, so it stays last and nothing waits unseen beneath it.
        const isMessage = (row: ApprovalFieldRow) => row.path === 'initialInput.text';
        // How much its Agent asks is in the request's own start settings; a start can ask less than the Session that wants it, so they aren't folded away.
        const saysHowMuch = start.startSettings !== undefined && Object.hasOwn(start.startSettings, APPROVAL_INVOLVEMENT_SETTING_ID);
        const asked = props.presentation.rows.map(row => saysHowMuch && row.path === 'startSettings' ? { ...row, lead: true as const } : row);
        return { ...props.presentation, rows: [...asked.filter(row => !isMessage(row)), ...rows, ...asked.filter(isMessage)] };
    }, [access, copiesTo, machine, props.presentation, start]);
    return props.children(presentation);
}
