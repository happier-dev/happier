import { MachineAccessGrantRemoveInputV1Schema, MachineAccessGrantSetInputV1Schema, MachineAccessLeaveInputV1Schema,
    MachineAccessPrepareKeysInputV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { describeApprovalActionFields, type ApprovalActionReference } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { describeMachineShareTrust, type MachineShareExecution } from '@/components/sharing/machines/machineShareTrust';
import { t } from '@/text';

/** What a surface read for a sharing request; null while a fact is unknown to this viewer. */
export type MachineAccessApprovalNames = Readonly<{ machine: string | null; principal: string | null; execution: MachineShareExecution | null }>;

type MachineAccessRequest = Readonly<{ actionId: string; actionArgs?: unknown }>;

export function isMachineAccessApproval(actionId: string | null | undefined): boolean {
    return actionId === 'machines.access.grant.set' || actionId === 'machines.access.grant.remove'
        || actionId === 'machines.access.leave' || actionId === 'machines.access.prepareKeys';
}

/** The person, Team or group whose access the request changes. */
export function readMachineAccessApprovalPrincipal(request: MachineAccessRequest): ApprovalActionReference | undefined {
    if (!isMachineAccessApproval(request.actionId)) return undefined;
    const row = describeApprovalActionFields({ actionId: request.actionId, actionArgs: request.actionArgs }).rows.find(field => field.path === 'principal');
    return row?.kind === 'value' ? row.reference : undefined;
}

/** What the recipient may do and what their work may use of their Account, as the share sheet names both; an Inbox row says it beside the recipient's name. */
export function readMachineAccessApprovalLevel(request: MachineAccessRequest): string | null {
    const grant = request.actionId === 'machines.access.grant.set'
        ? MachineAccessGrantSetInputV1Schema.safeParse(request.actionArgs).data : undefined;
    if (!grant?.level) return null;
    return joinHappierFacts(t(grant.level === 'admin' ? 'machines.sharing.manage' : 'machines.sharing.use'),
        // Left out, only somebody new gets Full, as the card's full text says.
        t(grant.accessClass ? `machines.sharing.accessClass.${grant.accessClass}` : 'machines.sharing.approval.accountAccessUnsetFact'));
}

/**
 * What a sharing request does, in the names this viewer can read. The request's stored sentence carries the raw Machine
 * id in older requests, so it is never shown for these Actions.
 */
export function describeMachineAccessApproval(request: MachineAccessRequest & Readonly<{ machineAccessNames?: MachineAccessApprovalNames }>): string | null {
    if (!isMachineAccessApproval(request.actionId)) return null;
    const machine = request.machineAccessNames?.machine ?? t('machines.sharing.approval.unnamed.machine');
    const who = (kind: 'account' | 'team' | 'group') => {
        const name = request.machineAccessNames?.principal;
        if (!name) return t(`machines.sharing.approval.unnamed.${kind}`);
        return kind === 'account' ? name : t(`machines.sharing.approval.${kind}`, { name });
    };
    const execution = request.machineAccessNames?.execution;
    const { lead, detail } = describeMachineShareTrust(execution?.placement ?? null, execution?.recipient ?? true, machine,
        execution?.isolation, execution?.hostsHome);
    // A Machine this device never read gets no statement about how work runs there.
    const trust = execution ? `${lead} ${detail}` : lead;
    if (request.actionId === 'machines.access.grant.set') {
        const { data } = MachineAccessGrantSetInputV1Schema.safeParse(request.actionArgs);
        if (!data) return null;
        // A member's own restriction names no level: it only decides what their work there may use of their Account.
        if (data.restrictSelf !== undefined) return data.restrictSelf ? t('machines.sharing.approval.restrictSelf', { machine })
            : t('machines.sharing.recipientTrustLead', { machine });
        const access = t('machines.sharing.approval.share', { person: who(data.principal.kind), machine });
        // Left out, the Home gives a new grant Full access, so the card says it.
        const account = data.accessClass === undefined ? t('machines.sharing.approval.accountAccessUnset')
            : `${t('machines.sharing.accessClass.grantLabel')}: ${t(`machines.sharing.accessClass.${data.accessClass}`)} — ${
                t(`machines.sharing.accessClass.${data.accessClass}Detail`, { machine })}`;
        return [data.level === 'admin' ? `${access}\n${t('machines.sharing.manage')} — ${t('machines.sharing.manageHelp', { machine })}` : access,
            account, trust].join('\n\n');
    }
    if (request.actionId === 'machines.access.grant.remove') {
        const { data } = MachineAccessGrantRemoveInputV1Schema.safeParse(request.actionArgs);
        return data ? t('machines.sharing.approval.remove', { person: who(data.principal.kind), machine }) : null;
    }
    if (request.actionId === 'machines.access.leave') {
        return MachineAccessLeaveInputV1Schema.safeParse(request.actionArgs).success ? t('machines.sharing.leaveLoss', { machine }) : null;
    }
    return MachineAccessPrepareKeysInputV1Schema.safeParse(request.actionArgs).success
        ? [t('machines.sharing.approval.prepareKeys', { machine }), trust].join('\n\n') : null;
}
