import { randomUUID } from "node:crypto";
import { openWorkflowInvocationFilmStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import type { WorkflowRunChangeHintV1 } from "@happier-dev/protocol/changes";
import { WorkflowRunReportFileIdV1Schema, type WorkflowRunFilmUploadV1 } from "@happier-dev/protocol/workflows/workflowRunStorageV1";
import { checkWorkflowRunFileStorageBudgetInTx } from "@/app/artifacts/artifactStorageService";
import { markAccountProjectionChanges } from "@/app/changes/markAccountChanged";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { discardAccountPrivateFileCandidate, discardAfterRefusal, settleAccountPrivateFileUploadInTx,
    workflowRunFileUploadPrefix, writeAccountPrivateFileCandidate } from "@/storage/privateFiles/accountPrivateFileCustody";
import { assertWorkflowStoredEnvelopeOuterForMode } from "./runs/storedContent";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import { inReadSnapshot, inTx, type ResolvedTransactionResult, type Tx } from "@/storage/inTx";
import { openPrivateBinaryContent, preparePrivateBinaryContent, readStagedPrivateBinaryStoredSize } from "@/storage/privateFiles/privateBinaryContent";
import { acquireWorkflowPublicationLocksInTx } from "./acquireWorkflowPublicationLocksInTx";
import { readWorkflowRunOwnerCurrentnessInTx, readWorkflowRunWithKeyProjectionInTx, resolveWorkflowRunAdmissionRecipientAccountIdsInTx,
    WorkflowRunAccessError, workflowRunKeyFactsSelect } from "./workflowRunAccess";

export function workflowRunFileStorageKey(fileId: string, uploadId: string): string {
    return `workflow-runs/${fileId}/${uploadId}`;
}

export function workflowRunFileContentPath(accountId: string, runId: string, fileId: string): string[] {
    return ["workflow-run-file", accountId, runId, fileId];
}

export async function readWorkflowRunFile(params: Readonly<{
    actorAccountId: string; runId: string; fileId: string; authentication?: SessionAccessAuthentication; retainedHistory?: true;
}>): Promise<Uint8Array> {
    const { file, ownerAccountId } = await inReadSnapshot(async tx => {
        const { keyCensus } = await readWorkflowRunWithKeyProjectionInTx(tx, params,
            where => tx.automationRun.findUnique({ where, select: {
                ...workflowRunKeyFactsSelect, workflowAcceptedSnapshotEnvelope: true, workflowDisplaySummaryEnvelope: true,
            } }));
        const file = await tx.workflowRunFile.findFirst({
            where: { id: params.fileId, runId: params.runId },
            select: { storageKey: true, encryptionMode: true },
        });
        if (!file || (WorkflowRunReportFileIdV1Schema.safeParse(params.fileId).success && params.actorAccountId !== keyCensus.ownerAccountId)) throw new WorkflowRunAccessError("run_not_found");
        if (file.encryptionMode !== keyCensus.encryptionMode) throw new WorkflowRunAccessError("content_unavailable");
        return { file, ownerAccountId: keyCensus.ownerAccountId };
    }, { transactionClass: "workflow-read-run-file" });
    return await openPrivateBinaryContent(workflowRunFileContentPath(ownerAccountId, params.runId, params.fileId), file);
}

export type StagedWorkflowRunFile = Readonly<{ tempPath: string; sizeBytes: number; sha256: string }>;

type WorkflowRunFileUpload = Readonly<{ id: string; t: 'plain' | 'encrypted'; staged: StagedWorkflowRunFile }>;

/** Film and report candidates settle through the same quota, fence and private-file custody. */
export async function writeWorkflowRunInvocationFile<Result>(input: Readonly<{
    accountId: string; runId: string; file?: WorkflowRunFileUpload;
    acquirePublicationLocksInTx?: (tx: Tx) => Promise<void>;
}>, commit: (tx: Tx, mode: 'plain' | 'e2ee', save: () => Promise<boolean>) => Promise<Result>, unavailable: Result): Promise<ResolvedTransactionResult<Result>> {
    const { accountId, runId, file } = input;
    const candidate = file ? {
        ...preparePrivateBinaryContent(workflowRunFileContentPath(accountId, runId, file.id), { t: file.t, staged: file.staged }),
        path: workflowRunFileStorageKey(file.id, randomUUID()), accountId,
        writingReuseKey: `${workflowRunFileUploadPrefix}writing`, rejectedReuseKey: `${workflowRunFileUploadPrefix}rejected`,
    } : undefined;
    let committed = false;
    try {
        if (candidate) await writeAccountPrivateFileCandidate({ ...candidate, bytes: candidate.stored });
        const result = await inTx<Result>(async tx => {
            // inTx can retry. Only the successful transaction may own this candidate.
            committed = false;
            await input.acquirePublicationLocksInTx?.(tx);
            const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
            if (fence.status !== 'ready') return unavailable;
            const mode = fence.account.currentness.encryptionMode;
            return await commit(tx, mode, async () => {
                if (!file || !candidate) return true;
                const settled = await settleAccountPrivateFileUploadInTx(tx, {
                    accountId, file: { path: candidate.path }, writingReuseKey: candidate.writingReuseKey,
                });
                if (settled !== 'settled') return false;
                await tx.workflowRunFile.create({ data: {
                    id: file.id, runId, storageKey: candidate.path, encryptionMode: mode,
                    storedSizeBytes: BigInt(candidate.stored.byteLength),
                } });
                committed = true;
                return true;
            });
        }, { transactionClass: 'workflow-run-write-invocation-file' }).catch(error => {
            committed = false;
            throw error;
        });
        return result;
    } finally {
        if (candidate && !committed) await discardAfterRefusal(() => discardAccountPrivateFileCandidate(candidate));
    }
}

type FilmUpload = Readonly<{
    runId: string;
    invocationId: string;
    accountId: string;
    upload: WorkflowRunFilmUploadV1;
}>;

function readFilmUploadEnvelope({ upload, accountId, runId, invocationId }: FilmUpload) {
    const envelope = parseWorkflowStoredContentEnvelopeV1(upload.filmEnvelope);
    if (!envelope) return null;
    const mode: 'plain' | 'e2ee' = envelope.t === 'plain' ? 'plain' : 'e2ee';
    const binding = { v: 1, purpose: 'invocation_film', accountId, runId, recordId: invocationId } as const;
    assertWorkflowStoredEnvelopeOuterForMode({ raw: upload.filmEnvelope, mode, binding });
    if (upload.file && (upload.file.t === 'plain') !== (mode === 'plain')) return null;
    return { envelope, mode, binding };
}

type FilmUploadCheck = 'admitted' | 'replayed' | 'quota_exceeded' | 'storage_unavailable';
export type WorkflowRunFilmWriteResult = 'saved' | 'quota_exceeded' | 'storage_unavailable' | 'invalid_input';

async function checkWorkflowRunFilmUploadInTx(tx: Tx, input: FilmUpload, mode: 'plain' | 'e2ee',
    accountMode: string | undefined, storedBytes: number | undefined): Promise<FilmUploadCheck> {
    const { accountId, runId, invocationId, upload } = input;
    if (accountMode !== mode) return 'storage_unavailable';
    const row = await tx.workflowRunInvocation.findFirst({
        where: { id: invocationId, runId, run: { accountId, attempt: upload.parentAttempt, workflowCustodyState: { not: null } } },
        select: { filmEnvelope: true },
    });
    if (!row) return 'storage_unavailable';
    if (row.filmEnvelope === upload.filmEnvelope) return 'replayed';
    if (row.filmEnvelope !== (upload.previousEnvelope ?? null)) return 'storage_unavailable';
    if (storedBytes !== undefined && await checkWorkflowRunFileStorageBudgetInTx(tx, accountId, storedBytes)) {
        return 'quota_exceeded';
    }
    return 'admitted';
}

/** The write transaction remains authoritative when metadata or budget changes during transfer. */
export async function inspectWorkflowRunFilmUpload(input: FilmUpload): Promise<'admitted' | WorkflowRunFilmWriteResult> {
    const parsed = readFilmUploadEnvelope(input);
    if (!parsed) return 'invalid_input';
    const { file } = input.upload;
    const storedBytes = file ? readStagedPrivateBinaryStoredSize(file.t, file.storedSizeBytes) : undefined;
    const result = await inReadSnapshot(async tx => {
        const currentness = await readWorkflowRunOwnerCurrentnessInTx(tx, input.accountId);
        return checkWorkflowRunFilmUploadInTx(tx, input, parsed.mode, currentness?.mode, storedBytes);
    }, { transactionClass: 'workflow-run-inspect-film-upload' });
    return result === 'replayed' ? 'saved' : result;
}

/** A test's Run ends before its film is saved, so nothing else would tell an open page that the film is there. */
async function publishSettledFilmInTx(tx: Tx, accountId: string, runId: string): Promise<void> {
    const run = await tx.automationRun.findUniqueOrThrow({ where: { id: runId },
        select: { accountId: true, sourceArtifactId: true, visibleTeamId: true } });
    const readers = await resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx, run);
    await markAccountProjectionChanges(tx, 'account', new Map([[`workflow-run:${runId}`, [accountId, ...readers]]]),
        { workflowRun: { summary: null, attentionChanged: false, previousCursor: null } satisfies WorkflowRunChangeHintV1 });
}

export async function writeWorkflowRunFilm(input: FilmUpload, staged?: StagedWorkflowRunFile): Promise<WorkflowRunFilmWriteResult> {
    const { accountId, runId, invocationId, upload } = input;
    const { filmEnvelope, file } = upload;
    const parsed = readFilmUploadEnvelope(input);
    if (!parsed || Boolean(staged) !== Boolean(file) || (staged && staged.sizeBytes !== file?.storedSizeBytes)) {
        return 'invalid_input';
    }
    const { envelope, mode, binding } = parsed;
    if (mode === 'plain') {
        const opened = openWorkflowInvocationFilmStoredEnvelopeV1({ mode, binding, envelope });
        if (opened.kind !== 'available') return 'invalid_input';
        const film = opened.content;
        if (film.status === 'kept') {
            if (!file || !staged || film.download.blobId !== file.id ||
                film.download.sizeBytes !== staged.sizeBytes || film.download.sha256 !== staged.sha256) return 'invalid_input';
        } else if (file) return 'invalid_input';
    }

    const settles = upload.previousEnvelope !== undefined;
    return await writeWorkflowRunInvocationFile<WorkflowRunFilmWriteResult>({ accountId, runId,
        ...(file && staged ? { file: { id: file.id, t: file.t, staged } } : {}),
        ...(settles ? { acquirePublicationLocksInTx: (tx: Tx) => acquireWorkflowPublicationLocksInTx(tx, { accountId, runIds: [runId],
            includeWatchers: false, includeFollowDestinations: false, includeManagedWakes: false, includeLegacyPendingInputSessions: false }) } : {}),
    }, async (tx, accountMode, save) => {
        const check = await checkWorkflowRunFilmUploadInTx(tx, input, mode, accountMode,
            file && readStagedPrivateBinaryStoredSize(file.t, file.storedSizeBytes));
        if (check !== 'admitted') return check === 'replayed' ? 'saved' : check;
        if (!await save()) return 'storage_unavailable';
        await tx.workflowRunInvocation.update({ where: { id: invocationId }, data: { filmEnvelope } });
        if (settles) await publishSettledFilmInTx(tx, accountId, runId);
        return 'saved';
    }, 'storage_unavailable');
}
