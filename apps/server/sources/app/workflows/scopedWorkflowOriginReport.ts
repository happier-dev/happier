import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AUTOMATION_RUN_TERMINAL_STATES_V3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import {
    ScopedWorkflowOriginReportEnvelopeSchema, WORKFLOW_ORIGIN_REPORT_GRANT_KIND, workflowOriginReportLocalId, workflowOriginReportLocalIdPrefix,
    type ScopedWorkflowOriginReportRequest,
} from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { readCurrentAttachedRunMachineAdmissionInTx } from '@/app/api/socket/sessionScopedBinding';
import { readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { hasFullGuestSignInAccessInTx } from '@/app/session/secretGrants/requesterSignInGrant';
import { writeSessionTranscriptMessageInTx } from '@/app/session/sessionTranscriptWrite';
import { markSessionProjectionRecipientsChanged } from '@/app/session/changeTracking/markSessionProjectionRecipientsChanged';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { warn } from '@/utils/logging/log';
import { decodeSessionMessageContentFromStorage } from '@/storage/sessionMessageContent';
import { clearScopedWorkflowOriginReportsInTx } from './scopedWorkflowOriginReportGrantStorage';
import type { Tx } from '@/storage/inTx';

export const SCOPED_WORKFLOW_ORIGIN_REPORT_PROVENANCE = { kind: 'non_dependent', source: 'external' } as const;

type Origin = Readonly<{ accountId: string; sessionId: string; machineId: string; installationId: string }>;
type ReportIdentity = Readonly<{ runId: string; revision: number }>;
type ReportContent = Readonly<{ t: 'encrypted'; c: string }>;

function reportGrantPlacement(origin: Origin) {
    return { kind: WORKFLOW_ORIGIN_REPORT_GRANT_KIND, sessionId: origin.sessionId,
        machineId: origin.machineId, installationId: origin.installationId };
}

async function admitScopedWorkflowReportOriginInTx(tx: Tx, origin: Origin) {
    await acquireSessionAccountCursorLocksInTx(tx, [origin.sessionId], [origin.accountId]);
    const session = await tx.session.findFirst({
        where: { id: origin.sessionId, accountId: origin.accountId, archivedAt: null, currentStorageState: 'hosted',
            encryptionMode: 'e2ee', account: { encryptionMode: 'e2ee' } },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true },
    });
    const target = session && readStoredSessionMachineBinding(session);
    if (!target || target.machineId !== origin.machineId || target.installationId !== origin.installationId) return false;
    const admission = await readCurrentAttachedRunMachineAdmissionInTx({ tx, ...origin, currentAccessOnly: true, lockAuthority: true });
    return admission?.installationId === origin.installationId && await hasFullGuestSignInAccessInTx(tx, origin);
}

/** Terminal custody contains an encrypted report only. It cannot open a Run or lend a sign-in. */
export async function keepScopedWorkflowOriginReportInTx(tx: Tx, report: Origin & ReportIdentity & Readonly<{ content: ReportContent }>) {
    if (!await admitScopedWorkflowReportOriginInTx(tx, report)) return;
    const subjectKey = createHash('sha256').update(JSON.stringify([
        WORKFLOW_ORIGIN_REPORT_GRANT_KIND, report.accountId, report.sessionId, report.machineId,
        report.installationId, report.runId, report.revision,
    ])).digest('hex');
    await tx.machineSecretGrant.create({ data: {
        ...reportGrantPlacement(report), subjectKey, name: report.runId,
        resourceRevision: report.revision, contentEnvelope: report.content.c,
    } });
}

/** The reserved local id identifies the same report on retry after the grant is gone. */
function readStoredReport(tx: Tx, sessionId: string, runId: string, revision?: number) {
    return tx.sessionMessage.findFirst({ where: { sessionId, messageRole: 'agent',
        transcriptObservationProvenance: { equals: SCOPED_WORKFLOW_ORIGIN_REPORT_PROVENANCE },
        localId: revision === undefined ? { startsWith: workflowOriginReportLocalIdPrefix(runId) }
            : workflowOriginReportLocalId(runId, revision) },
        orderBy: { seq: 'desc' }, select: { localId: true, content: true, contentBytes: true },
    });
}

export async function deliverScopedWorkflowOriginReportInTx(tx: Tx, origin: Origin, request: ScopedWorkflowOriginReportRequest,
    acknowledge: (identity: ReportIdentity) => Promise<unknown>) {
    if (!await admitScopedWorkflowReportOriginInTx(tx, origin)) return null;
    const runs = {
        accountId: origin.accountId, originSessionId: origin.sessionId, resultRecipientSessionId: null,
        state: { in: [...AUTOMATION_RUN_TERMINAL_STATES_V3] }, workflowCustodyState: { not: null },
        originDeliveryAckRevision: { not: null },
    } satisfies Prisma.AutomationRunWhereInput;
    if (request.operation !== 'pull') {
        const run = await tx.automationRun.findFirst({ where: { ...runs, id: request.runId, revision: { gte: request.revision } },
            select: { originDeliveryAckRevision: true },
        });
        if (!run || run.originDeliveryAckRevision === null) return { current: false };
        const stored = await readStoredReport(tx, origin.sessionId, request.runId, request.revision);
        if (!stored) return { current: false };
        if (request.operation === 'ack') await acknowledge(request);
        return { current: request.revision > run.originDeliveryAckRevision };
    }

    const run = await tx.automationRun.findFirst({
        where: { ...runs, revision: { gt: tx.automationRun.fields.originDeliveryAckRevision },
            ...(request.cursor ? { id: { gt: request.cursor } } : {}) },
        orderBy: { id: 'asc' }, select: { id: true, revision: true, originDeliveryAckRevision: true },
    });
    if (!run) return {};
    const page = { nextCursor: run.id };
    const placement = reportGrantPlacement(origin);
    const response = (revision: number, content: ReportContent) => ({
        ...page, report: { runId: run.id, revision, content },
    });
    const stored = await readStoredReport(tx, origin.sessionId, run.id);
    if (stored) {
        const suffix = stored.localId?.slice(workflowOriginReportLocalIdPrefix(run.id).length) ?? '';
        const revision = /^[1-9][0-9]*$/.test(suffix) ? Number(suffix) : NaN;
        const content = ScopedWorkflowOriginReportEnvelopeSchema.safeParse(decodeSessionMessageContentFromStorage(stored));
        return content.success && Number.isSafeInteger(revision) && revision <= run.revision
            && run.originDeliveryAckRevision !== null && revision > run.originDeliveryAckRevision
            ? response(revision, content.data) : page;
    }
    const grant = await tx.machineSecretGrant.findFirst({ where: { ...placement, name: run.id },
        select: { subjectKey: true, resourceRevision: true, contentEnvelope: true },
    });
    if (!grant || grant.resourceRevision === null || run.originDeliveryAckRevision === null
        || grant.resourceRevision <= run.originDeliveryAckRevision || grant.resourceRevision > run.revision) return page;
    const revision = grant.resourceRevision;
    const content = { t: 'encrypted', c: grant.contentEnvelope } as const;
    const localId = workflowOriginReportLocalId(run.id, revision);
    const occupied = await tx.sessionMessage.findUnique({
        where: { sessionId_localId: { sessionId: origin.sessionId, localId } },
        select: { id: true },
    });
    const saved = occupied ? null : await writeSessionTranscriptMessageInTx(tx, {
        sessionId: origin.sessionId, writeAuthority: 'hosted', sessionEncryptionMode: 'e2ee', storagePolicy: 'required_e2ee',
        content, localId, sidechainId: null, messageRole: 'agent',
        transcriptObservationProvenance: SCOPED_WORKFLOW_ORIGIN_REPORT_PROVENANCE,
    });
    if (!saved?.ok) {
        warn({ module: 'workflows', runId: run.id, revision }, 'Could not store the scoped Workflow report');
        return page;
    }
    await clearScopedWorkflowOriginReportsInTx(tx, { subjectKey: grant.subjectKey });
    await markSessionProjectionRecipientsChanged({
        tx, sessionId: origin.sessionId, publication: saved.publication, memoryLocalityChanged: false,
        hint: { lastMessageSeq: saved.message.seq, lastMessageId: saved.message.id, memoryIndexableAppendChanged: true },
    });
    return response(revision, content);
}
