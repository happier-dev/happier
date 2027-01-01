import { randomUUID } from 'node:crypto';
import { workflowRunReportFileIdV1 }
    from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { AccountEncryptionMigrateAutomationsDirective } from '@happier-dev/protocol/account/encryptionMigrate';
import { openWorkflowInvocationFilmStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 }
    from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { BinaryBlobAccountEncryptionStageV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { WorkflowRunFile } from '@prisma/client';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { discardAccountPrivateFileCandidate, discardAfterRefusal, deleteAccountPrivateFileUploads,
    settleAccountPrivateFileUploadInTx, workflowRunFileUploadPrefix, writeAccountPrivateFileCandidate } from '@/storage/privateFiles/accountPrivateFileCustody';
import { openPrivateBinaryContent, preparePrivateBinaryContent, type PrivateBinaryContentInput } from '@/storage/privateFiles/privateBinaryContent';
import { preparePrivateBinaryConversion, type PreparedPrivateBinaryConversion } from '@/storage/privateFiles/privateBinaryConversion';
import { workflowRunFileContentPath, workflowRunFileStorageKey } from './workflowRunFileService';

const writing = `${workflowRunFileUploadPrefix}writing`;
const rejected = `${workflowRunFileUploadPrefix}rejected`;
const stageKey = (mode: string) => `${workflowRunFileUploadPrefix}conversion:${mode}`;

export type PreparedWorkflowRunFileConversions = ReadonlyMap<string, PreparedPrivateBinaryConversion<WorkflowRunFile>>;

type WorkflowRunFileConversions = readonly PreparedPrivateBinaryConversion<WorkflowRunFile>[];

type ReportFileAddress = Readonly<{ runId: string; invocationId: string }>;

export async function readWorkflowRunReportFileIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; mode: 'plain' | 'e2ee'; addresses: readonly ReportFileAddress[];
}>): Promise<ReadonlySet<string>> {
    const reportIds = input.addresses.map(({ runId, invocationId }) => workflowRunReportFileIdV1(input.accountId, runId, invocationId));
    const present = new Set<string>();
    for (const ids of portableQueryChunks({ values: reportIds, bindingsPerValue: 1 })) {
        const files = await tx.workflowRunFile.findMany({
            where: { id: { in: [...ids] }, run: { accountId: input.accountId }, encryptionMode: input.mode },
            select: { id: true },
        });
        for (const { id } of files) present.add(id);
    }
    return present;
}

type FileAddress = Readonly<{ accountId: string; runId: string; fileId: string }>;

export async function stageWorkflowRunFileConversion(input: FileAddress & Readonly<{
    content: PrivateBinaryContentInput;
}>): Promise<BinaryBlobAccountEncryptionStageV1 | null> {
    const { accountId, runId, fileId, content } = input;
    const mode = content.t === 'plain' ? 'plain' : 'e2ee';
    const where = { id: fileId, runId, run: { accountId, workflowCustodyState: { not: null } } };
    const source = await db.workflowRunFile.findFirst({ where, select: { storageKey: true, encryptionMode: true } });
    if (!source || source.encryptionMode === mode) return null;
    const prepared = preparePrivateBinaryContent(workflowRunFileContentPath(accountId, runId, fileId), content);
    const uploadId = randomUUID();
    const candidate = { accountId, path: workflowRunFileStorageKey(fileId, uploadId), writingReuseKey: writing, rejectedReuseKey: rejected };
    let settled = false;
    try {
        await writeAccountPrivateFileCandidate({ ...candidate, id: uploadId, bytes: prepared.stored,
            storedSizeBytes: BigInt(prepared.stored.byteLength) });
        settled = await inTx(async tx => {
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
            if (fence.status !== 'ready' || fence.account.currentness.encryptionMode !== source.encryptionMode
                || !await tx.workflowRunFile.findFirst({ where: { ...where, ...source }, select: { id: true } })) return false;
            return await settleAccountPrivateFileUploadInTx(tx, { accountId, file: { id: uploadId },
                writingReuseKey: writing, reuseKey: stageKey(mode) }) === 'settled';
        }, { transactionClass: 'workflow-run-stage-file-conversion' });
        return settled ? { t: content.t, uploadId, contentSha256: prepared.contentSha256 } : null;
    } finally {
        if (!settled) await discardAfterRefusal(() => discardAccountPrivateFileCandidate(candidate));
    }
}

export async function prepareWorkflowRunFileConversions(accountId: string,
    directive: AccountEncryptionMigrateAutomationsDirective): Promise<PreparedWorkflowRunFileConversions> {
    const prepared = new Map<string, PreparedPrivateBinaryConversion<WorkflowRunFile>>();
    if (directive.action !== 'migrate') return prepared;
    for (const run of directive.runs) for (const invocation of run.workflow?.invocations ?? []) {
        for (const file of [invocation.film?.file, invocation.reportFile]) {
            if (!file) continue;
            const source = await db.workflowRunFile.findFirst({ where: { id: file.fileId, runId: run.runId, run: { accountId } } });
            if (!source) continue;
            const mode = file.content.t === 'plain' ? 'plain' : 'e2ee';
            const storageKey = workflowRunFileStorageKey(file.fileId, file.content.uploadId);
            let target = source;
            if (source.storageKey !== storageKey) {
                const candidate = await db.uploadedFile.findFirst({
                    where: { id: file.content.uploadId, accountId, path: storageKey, reuseKey: stageKey(mode) },
                    select: { storedSizeBytes: true },
                });
                if (candidate?.storedSizeBytes == null) continue;
                target = { ...source, storageKey, encryptionMode: mode, storedSizeBytes: candidate.storedSizeBytes };
            }
            const path = workflowRunFileContentPath(accountId, run.runId, file.fileId);
            const conversion = await preparePrivateBinaryConversion({ accountId, source, target, stage: file.content,
                expectedContentSha256: file.expectedContentSha256, open: row => openPrivateBinaryContent(path, row) });
            if (conversion) prepared.set(file.content.uploadId, conversion);
        }
    }
    return prepared;
}

type WorkflowMigrationRuns = Extract<AccountEncryptionMigrateAutomationsDirective, { action: 'migrate' }>['runs'];

/** Both commit and replay require the same Run-owned files as the signed directive. */
export async function matchWorkflowRunFileConversionsInTx(input: Readonly<{
    tx: Tx; accountId: string; toMode: 'plain' | 'e2ee'; runs: WorkflowMigrationRuns;
    prepared?: PreparedWorkflowRunFileConversions; replay?: true;
}>): Promise<WorkflowRunFileConversions | null> {
    const { tx, accountId, toMode, runs, prepared, replay } = input;
    const runIds = runs.filter(run => !!run.workflow).map(run => run.runId);
    const files = new Map<string, WorkflowRunFile>();
    for (const ids of portableQueryChunks({ values: runIds, bindingsPerValue: 1 })) {
        for (const file of await tx.workflowRunFile.findMany({ where: { runId: { in: [...ids] } } })) files.set(file.id, file);
    }
    const convert: PreparedPrivateBinaryConversion<WorkflowRunFile>[] = [];
    for (const run of runs) for (const invocation of run.workflow?.invocations ?? []) {
        const { film, reportFile } = invocation;
        if (reportFile && reportFile.fileId !== workflowRunReportFileIdV1(accountId, run.runId, invocation.id)) return null;
        let filmDownload: { blobId: string; sha256: string; sizeBytes: number } | undefined;
        if (film) {
            const binding = { v: 1, purpose: 'invocation_film', accountId, runId: run.runId, recordId: invocation.id } as const;
            const plain = openWorkflowInvocationFilmStoredEnvelopeV1({ mode: 'plain', binding,
                envelope: parseWorkflowStoredContentEnvelopeV1(toMode === 'e2ee' ? film.sourceEnvelope : film.envelope) });
            if (plain.kind !== 'available' || (plain.content.status === 'kept') !== Boolean(film.file)) return null;
            if (plain.content.status === 'kept') filmDownload = plain.content.download;
        }
        for (const file of [film?.file, reportFile]) {
            if (!file) continue;
            const conversion = prepared?.get(file.content.uploadId);
            const row = files.get(file.fileId);
            if (!conversion || !row || row.runId !== run.runId || conversion.source.runId !== run.runId ||
                conversion.source.id !== row.id || conversion.source.storageKey !== row.storageKey ||
                conversion.source.encryptionMode !== row.encryptionMode || conversion.source.storedSizeBytes !== row.storedSizeBytes ||
                conversion.target.candidate === Boolean(replay) || conversion.target.row.encryptionMode !== toMode ||
                conversion.expectedContentSha256 !== file.expectedContentSha256 || conversion.target.contentSha256 !== file.content.contentSha256) return null;
            if (file === film?.file && filmDownload) {
                if (filmDownload.blobId !== row.id) return null;
                if (toMode === 'plain' && (filmDownload.sha256 !== conversion.target.contentSha256 ||
                    filmDownload.sizeBytes !== conversion.target.sizeBytes)) return null;
                if (toMode === 'e2ee' && (filmDownload.sha256 !== file.expectedContentSha256 ||
                    (!replay && filmDownload.sizeBytes !== conversion.sourceSizeBytes))) return null;
            }
            files.delete(row.id);
            convert.push(conversion);
        }
    }
    return files.size === 0 ? convert : null;
}

export async function activateWorkflowRunFileConversionsInTx(tx: Tx, accountId: string,
    writes: WorkflowRunFileConversions): Promise<boolean> {
    for (const write of writes) {
        const { target, source } = write;
        const current = await tx.uploadedFile.deleteMany({
            where: { accountId, path: target.row.storageKey, reuseKey: stageKey(target.row.encryptionMode),
                storedSizeBytes: target.row.storedSizeBytes },
        });
        if (current.count !== 1) return false;
        const updated = await tx.workflowRunFile.updateMany({ where: source, data: {
            storageKey: target.row.storageKey, encryptionMode: target.row.encryptionMode, storedSizeBytes: target.row.storedSizeBytes,
        } });
        if (updated.count !== 1) return false;
        await tx.uploadedFile.create({ data: { accountId, path: source.storageKey, reuseKey: rejected } });
    }
    return true;
}

export async function cancelWorkflowRunFileConversion(accountId: string, uploadId: string): Promise<void> {
    const candidate = await inTx(async tx => {
        await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
        const row = await tx.uploadedFile.findFirst({ where: { id: uploadId, accountId,
            reuseKey: { in: [stageKey('plain'), stageKey('e2ee'), rejected] } }, select: { path: true, reuseKey: true } });
        if (!row) return null;
        await tx.uploadedFile.update({ where: { id: uploadId }, data: { reuseKey: rejected } });
        return row;
    }, { transactionClass: 'workflow-run-cancel-file-conversion' });
    if (candidate) await deleteAccountPrivateFileUploads([{ accountId, id: uploadId, path: candidate.path, reuseKey: rejected }]);
}

export async function cleanupReplacedWorkflowRunFiles(accountId: string): Promise<void> {
    const rows = await db.uploadedFile.findMany({ where: { accountId, reuseKey: rejected },
        select: { id: true, path: true, accountId: true, reuseKey: true } });
    await deleteAccountPrivateFileUploads(rows);
}
