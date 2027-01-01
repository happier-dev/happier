import { randomUUID } from 'node:crypto';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    SharedChartCheckRecipientsV1Schema,
    type SharedChartCheckConsentMutationV1,
    type SharedChartCheckConsentNoticeSourceV1,
    type SharedChartCheckConsentResultV1,
    type SharedChartCheckRecipientV1,
} from '@happier-dev/protocol/automations/sharedChartCheckConsentV1';
import type { AutomationTriggerReferenceV1 } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { writeAccountNotice, writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { readArtifactContentAvailabilityForCallerInTx, resolveArtifactAccessBatchInTx,
    resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { retireAccountNoticeInTx } from '@/app/artifacts/artifactWriteService';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { updateRowsFromValuesInTx } from '@/storage/updateRowsFromValues';
import { log } from '@/utils/logging/log';
import { lockAutomationForMutationInTx } from './lockAutomationForMutation';

type CheckInput = Readonly<{
    checkRef: AutomationTriggerReferenceV1;
    accountId: string;
    authentication: SessionAccessAuthentication;
}>;

export function sharedChartCheckWhere(checkRef: Readonly<{ automationId: string; triggerId: string }>) {
    return {
        id: checkRef.triggerId, automationId: checkRef.automationId, deletedAt: null,
        chartArtifactId: { not: null }, automation: { deletedAt: null },
    };
}

export function readSharedChartCheckRecipients(stored: string | null): SharedChartCheckRecipientV1[] {
    if (stored === null) return [];
    return SharedChartCheckRecipientsV1Schema.parse(JSON.parse(stored));
}

function serializeSharedChartCheckRecipients(recipients: readonly SharedChartCheckRecipientV1[]): string | null {
    return recipients.length ? JSON.stringify(recipients) : null;
}

/** Find foreign Checks with the retired Account's recipient entry, including soft-deleted triggers. */
export async function readSharedChartCheckRecipientErasureTargetsInTx(tx: Tx, accountId: string) {
    const { sql, identifier, dialect } = storageSql();
    const recipients = sql.sql`t.${identifier('sharedChartNoticeRecipientsJson')}`;
    const entry = `"accountId":${JSON.stringify(accountId)}`;
    // Consent writes always store compact JSON. Parse the current state before changing it.
    const containsEntry = dialect === 'postgres' ? sql.sql`strpos(${recipients}, ${entry}) > 0`
        : sql.sql`instr(${recipients}, ${entry}) > 0`;
    return tx.$queryRaw<Array<{ id: string; accountId: string }>>(sql.sql`
        SELECT t.${identifier('id')}, a.${identifier('accountId')}
        FROM ${identifier('AutomationTrigger')} t
        JOIN ${identifier('Automation')} a ON a.${identifier('id')} = t.${identifier('automationId')}
        WHERE a.${identifier('accountId')} <> ${accountId} AND ${containsEntry}
    `);
}

/** Erasure has admitted the Check owners. Reread consent under that fence before editing it. */
export async function eraseSharedChartCheckRecipientInTx(tx: Tx, accountId: string, triggerIds: readonly string[]): Promise<void> {
    for (const ids of portableQueryChunks({ values: triggerIds, bindingsPerValue: 1 })) {
        const checks = await tx.automationTrigger.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, sharedChartNoticeRecipientsJson: true },
        });
        const rows = checks.flatMap(check => {
            const before = readSharedChartCheckRecipients(check.sharedChartNoticeRecipientsJson);
            const after = before.filter(entry => entry.accountId !== accountId);
            if (after.length === before.length) return [];
            return [{ where: { id: check.id }, set: { sharedChartNoticeRecipientsJson: serializeSharedChartCheckRecipients(after) } }];
        });
        if (!await updateRowsFromValuesInTx(tx, { table: 'AutomationTrigger', rows })) {
            throw new Error('Shared Check recipient erasure did not update every admitted trigger');
        }
    }
}

async function readCheckInTx(tx: Tx, checkRef: AutomationTriggerReferenceV1) {
    const row = await tx.automationTrigger.findFirst({
        where: sharedChartCheckWhere(checkRef),
        select: {
            chartArtifactId: true, sharedChartNoticeRecipientsJson: true, updatedAt: true,
            automation: { select: { accountId: true, workflowDefinitionId: true } },
        },
    });
    if (!row?.chartArtifactId) return null;
    return {
        ownerId: row.automation.accountId,
        workflowDefinitionId: row.automation.workflowDefinitionId,
        chartArtifactId: row.chartArtifactId,
        updatedAt: row.updatedAt,
        recipients: readSharedChartCheckRecipients(row.sharedChartNoticeRecipientsJson),
    };
}

export async function canReadSharedCheckChartInTx(tx: Tx, input: Readonly<{
    accountId: string; artifactId: string; authentication: SessionAccessAuthentication;
}>): Promise<boolean> {
    const available = await readArtifactContentAvailabilityForCallerInTx(tx, {
        actorAccountId: input.accountId, artifactIds: [input.artifactId], authentication: input.authentication,
    });
    return available.has(input.artifactId);
}

function viewerResult(entry: SharedChartCheckRecipientV1 | undefined): SharedChartCheckConsentResultV1 {
    return { ok: true, consent: { kind: 'viewer', myConsent: entry ? { state: entry.state, requestId: entry.requestId } : null } };
}

const checkNotFound = { ok: false, error: 'check_not_found' } as const;

export async function readSharedChartCheckConsent(input: CheckInput): Promise<SharedChartCheckConsentResultV1> {
    return inReadSnapshot(async tx => {
        const check = await readCheckInTx(tx, input.checkRef);
        if (!check) return checkNotFound;
        if (input.accountId === check.ownerId) return { ok: true, consent: { kind: 'owner', recipients: check.recipients } };
        if (check.workflowDefinitionId) {
            const access = (await resolveArtifactAccessBatchInTx(tx, {
                actorAccountId: input.accountId, authentication: input.authentication,
                artifactIds: [check.workflowDefinitionId],
            })).get(check.workflowDefinitionId);
            if (hasResourceAccessLevelV1(access?.level ?? null, 'edit')) {
                return { ok: true, consent: { kind: 'editor', recipients: check.recipients } };
            }
        }
        const myEntry = check.recipients.find(entry => entry.accountId === input.accountId);
        if (myEntry || await canReadSharedCheckChartInTx(tx, { ...input, artifactId: check.chartArtifactId })) {
            return viewerResult(myEntry);
        }
        return checkNotFound;
    }, { transactionClass: 'shared-chart-check-consent-read' });
}

function consentNotice(input: Readonly<{
    checkRef: AutomationTriggerReferenceV1; accountId: string; entry: SharedChartCheckRecipientV1;
    event: SharedChartCheckConsentNoticeSourceV1['event'];
}>): Parameters<typeof writeAccountNotice>[0] {
    return {
        accountId: input.accountId,
        title: 'shared_chart_check_consent',
        logModule: 'shared-chart-check-consent',
        body: {
            v: 1, type: input.event === 'asked' ? 'decision' : 'update', resolved: false,
            source: {
                kind: 'host', topic: 'shared_chart_check_consent', event: input.event,
                checkRef: input.checkRef, requesterAccountId: input.entry.accountId, requestId: input.entry.requestId,
            },
        },
    };
}

export async function mutateSharedChartCheckConsent(input: CheckInput & Readonly<{
    mutation: SharedChartCheckConsentMutationV1;
}>): Promise<SharedChartCheckConsentResultV1> {
    return inTx(async tx => {
        const initial = await tx.automationTrigger.findFirst({
            where: sharedChartCheckWhere(input.checkRef),
            select: { automation: { select: { accountId: true } } },
        });
        if (!initial) return checkNotFound;
        const ownerId = initial.automation.accountId;
        const mutation = input.mutation;
        const isOwner = input.accountId === ownerId;
        if ((mutation.kind === 'answer' || mutation.kind === 'remove') && !isOwner) return checkNotFound;
        if (mutation.kind === 'ask' && isOwner) return checkNotFound;
        const accountIds = mutation.kind === 'ask' ? [ownerId, input.accountId] : [ownerId];
        await acquireAccountChangePublicationLocksInTx(tx, accountIds, {
            includeSingleAccount: true, intent: await resolveArtifactPublicationAdmissionIntent(tx),
        });
        // A request authenticated before retirement cannot add a recipient after the erasure scan.
        if (mutation.kind === 'ask') {
            const requester = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
            if (!requester || !isActiveHomeAccountStatus(requester.status)) return checkNotFound;
        }
        await lockAutomationForMutationInTx(tx, { automationId: input.checkRef.automationId, accountId: ownerId });
        const check = await readCheckInTx(tx, input.checkRef);
        if (!check) return checkNotFound;
        const myEntry = check.recipients.find(entry => entry.accountId === input.accountId);
        const recipients = check.recipients;
        let viewerEntry: SharedChartCheckRecipientV1 | undefined;
        if (mutation.kind === 'ask') {
            if (!await canReadSharedCheckChartInTx(tx, { ...input, artifactId: check.chartArtifactId })) return checkNotFound;
            if (myEntry) return viewerResult(myEntry);
            viewerEntry = { accountId: input.accountId, state: 'asked', requestId: randomUUID() };
            const question = await writeAccountNoticeInTx(tx, {
                ...consentNotice({ checkRef: input.checkRef, accountId: ownerId, entry: viewerEntry, event: 'asked' }),
                artifactId: viewerEntry.requestId,
            });
            if (!question) return { ok: false, error: 'notice_not_delivered' } as const;
            recipients.push(viewerEntry);
        } else {
            const index = recipients.findIndex(entry => {
                if (mutation.kind === 'answer') return entry.requestId === mutation.requestId && entry.state === 'asked';
                return entry.accountId === (mutation.kind === 'remove' ? mutation.accountId : input.accountId);
            });
            const entry = recipients[index];
            if (!entry) {
                if (mutation.kind === 'answer') return { ok: false, error: 'request_not_found' } as const;
                if (isOwner) return { ok: true, consent: { kind: 'owner', recipients } } as const;
                return await canReadSharedCheckChartInTx(tx, { ...input, artifactId: check.chartArtifactId })
                    ? viewerResult(undefined) : checkNotFound;
            }
            if (entry.state === 'asked') {
                await retireAccountNoticeInTx(tx, ownerId, entry.requestId,
                    deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }));
            }
            if (mutation.kind === 'answer') {
                const accepted = mutation.decision === 'accept';
                if (accepted) recipients[index] = { ...entry, state: 'accepted' };
                else recipients.splice(index, 1);
                const notice = consentNotice({
                    checkRef: input.checkRef, accountId: entry.accountId, entry, event: accepted ? 'accepted' : 'declined',
                });
                afterTx(tx, () => {
                    void writeAccountNotice(notice).catch(() => {
                        log({ module: 'shared-chart-check-consent', level: 'warn' }, 'Check consent answer notice failed');
                    });
                });
            } else {
                recipients.splice(index, 1);
            }
        }
        await tx.automationTrigger.update({
            where: { id: input.checkRef.triggerId },
            data: { sharedChartNoticeRecipientsJson: serializeSharedChartCheckRecipients(recipients), updatedAt: check.updatedAt },
        });
        return isOwner ? { ok: true, consent: { kind: 'owner', recipients } } : viewerResult(viewerEntry);
    }, { transactionClass: 'shared-chart-check-consent-write' });
}
