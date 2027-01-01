import * as React from 'react';
import { describeApprovalConnectedServices } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { APPROVAL_INVOLVEMENT_SETTING_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { MachineAccessClassV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { useServerScopedMachineLabel } from '@/sync/store/hooks';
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
    const access = React.useMemo(() => MachineAccessClassV1Schema.safeParse(
        readRecord(readRecord(request.preview).requesterCredentialDisclosure).effectiveAccessClass).data, [request.preview]);
    const machineId = start?.executionTarget?.machineId ?? null;
    const machine = useServerScopedMachineLabel(access === 'restricted' ? serverId : null, machineId);
    const presentation = React.useMemo((): ApprovalFieldsPresentation => {
        if (!start) return props.presentation;
        const rows: ApprovalFieldRow[] = [];
        if (access) rows.push({ kind: 'value', path: 'accountAccess', title: t('machineDetailPage.security.accessClassTitle'), lead: true,
            value: t(access === 'restricted' ? 'machineDetailPage.security.accessClassRestricted' : 'machineDetailPage.security.accessClassFull'),
            ...(access === 'restricted' && machine ? { note: t('machineRequester.scopedSignIn', { machine }) } : {}) });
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
    }, [access, machine, props.presentation, start]);
    return props.children(presentation);
}
