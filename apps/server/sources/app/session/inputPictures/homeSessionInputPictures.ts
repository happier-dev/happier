import { createHash, randomUUID } from 'node:crypto';
import { createBoundHomePictureUploadId } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { AgentSessionVerifiedImageInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { sniffSessionMediaImageMimeTypeV1 } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';

import { MAX_ATTACHMENT_UPLOAD_FILE_BYTES_V1 } from '@happier-dev/protocol/transfers/attachments/attachmentLimitsV1';

import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readHomeCloudAgentInputPictures } from '@/app/session/cloud/homeCloudAgentCatalog';
import { readAdmittedHomeCloudOwnerMetadata } from '@/app/session/cloud/homeCloudOwnerMetadata';
import { readRetainedHomeCloudSelection } from '@/app/session/cloud/prepareAdmittedHomeCloudRuntime';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { resolveEncryptionWriteRejectionCode, type EncryptionPolicyRejectionCode } from '@/app/session/encryptionRejectionCodes';
import { readStoredCommittedSessionInputMachineTarget } from '@/app/session/messages/sessionInputAdmission';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { readPrivateFile } from '@/storage/blob/files';
import { db } from '@/storage/db';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import {
    deleteAccountPrivateFileUploads,
    discardAccountPrivateFileCandidate,
    discardAfterRefusal,
    homeSessionInputPictureUploadPrefix,
    isAccountPrivateFileUploadActiveInTx,
    settleAccountPrivateFileUploadInTx,
    writeAccountPrivateFileCandidate,
} from '@/storage/privateFiles/accountPrivateFileCustody';

export type HomeSessionInputPictureScope =
    | Readonly<{ kind: 'session'; sessionId: string }>
    | Readonly<{ kind: 'creation'; creationKey: string }>;

type PictureOwner = Readonly<{
    actorAccountId: string;
    scope: HomeSessionInputPictureScope;
    authentication: Pick<SessionAccessAuthentication, 'embedVisitorCredentialId'>;
}>;

const writingPrefix = homeSessionInputPictureUploadPrefix + 'writing:';
const stagedPrefix = homeSessionInputPictureUploadPrefix + 'staged:';
const admittedPrefix = homeSessionInputPictureUploadPrefix + 'admitted:';
const rejectedPrefix = homeSessionInputPictureUploadPrefix + 'rejected:';
const removedSessionReuseKey = rejectedPrefix + 'session-removed';

function fingerprint(input: Uint8Array | string): string {
    return createHash('sha256').update(input).digest('hex');
}

function reuseScope(scope: HomeSessionInputPictureScope): string {
    return scope.kind === 'session' ? 'session:' + fingerprint(scope.sessionId) : 'creation:' + fingerprint(scope.creationKey);
}

function requesterSuffix(input: PictureOwner): string {
    const visitor = input.authentication.embedVisitorCredentialId;
    return visitor === undefined ? '' : ':visitor:' + fingerprint(visitor);
}

function requesterScope(input: PictureOwner): string {
    return reuseScope(input.scope) + requesterSuffix(input);
}

const attemptSeparator = ':attempt:';

function stagedKeyFilter(key: string) {
    return [{ reuseKey: key }, { reuseKey: { startsWith: key + attemptSeparator } }];
}

function admittedReusePrefix(sessionId: string): string {
    return admittedPrefix + reuseScope({ kind: 'session', sessionId }) + ':';
}

function admittedReuseKey(sessionId: string, localId: string): string {
    return admittedReusePrefix(sessionId) + fingerprint(localId);
}

type StagePictureResult =
    | Readonly<{ ok: true; uploadId: string }>
    | Readonly<{ ok: false; error: 'session_input_picture_invalid' | 'session_input_picture_target_unavailable' | EncryptionPolicyRejectionCode }>;

type AuthenticatedPictureOwner = PictureOwner & Readonly<{ authentication: SessionAccessAuthentication }>;

async function readHomeSessionPictureTarget(input: AuthenticatedPictureOwner, sessionId: string) {
    return await inReadSnapshot(async tx => {
        const decision = await resolveSessionAccessForOperation(tx, {
            accountId: input.actorAccountId, sessionId, authentication: input.authentication,
            capability: 'submitAgentInput', routing: 'placement',
            apiTokenAction: { actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, targetMachineId: null },
        });
        if (decision.status !== 'allowed' || !decision.routingSession?.placement) return null;
        const { id, accountId, placement: facts } = decision.routingSession;
        const placement = readStoredCommittedSessionInputMachineTarget({ id, accountId, ...facts });
        if (!placement || !('kind' in placement) || placement.homeId !== await readCurrentServerIdentityId(process.env, tx)) {
            return null;
        }
        const target = await tx.session.findUnique({ where: { id }, select: { encryptionMode: true } });
        if (target?.encryptionMode !== 'plain' && target?.encryptionMode !== 'e2ee') return null;
        return { ownerAccountId: accountId, encryptionMode: target.encryptionMode };
    });
}

export async function stageHomeSessionInputPicture(input: AuthenticatedPictureOwner & Readonly<{
    bytes: Uint8Array;
    storagePolicy: string;
    beginAttempt?: boolean;
    uploadAttemptId?: string;
}>): Promise<StagePictureResult> {
    const sweepBefore = input.beginAttempt ? new Date() : undefined;
    if (input.bytes.byteLength > MAX_ATTACHMENT_UPLOAD_FILE_BYTES_V1
        || !sniffSessionMediaImageMimeTypeV1(input.bytes)) {
        return { ok: false, error: 'session_input_picture_invalid' };
    }
    const sessionId = input.scope.kind === 'session' ? input.scope.sessionId : null;
    const encryptedRefusal = (): StagePictureResult => ({
        ok: false, error: resolveEncryptionWriteRejectionCode({
            storagePolicy: input.storagePolicy, sessionEncryptionMode: 'e2ee', writeKind: 'plain',
        }),
    });
    if (sessionId !== null) {
        const target = await readHomeSessionPictureTarget(input, sessionId);
        if (!target) return { ok: false, error: 'session_input_picture_target_unavailable' };
        if (target.encryptionMode === 'e2ee') return encryptedRefusal();
        const metadata = await readAdmittedHomeCloudOwnerMetadata({ sessionId, ownerAccountId: target.ownerAccountId }).catch(error => {
            if (error instanceof PluginError) return null;
            throw error;
        });
        if (!metadata) {
            return { ok: false, error: 'session_input_picture_target_unavailable' };
        }
        const selection = readRetainedHomeCloudSelection(metadata.ownerEnvelope.v, metadata.hasTurn);
        const pictures = selection && await readHomeCloudAgentInputPictures(selection.identity);
        if (!pictures || input.bytes.byteLength > pictures.maxFileBytes) {
            return { ok: false, error: 'session_input_picture_invalid' };
        }
    }

    const scope = requesterScope(input);
    const stagedScope = input.uploadAttemptId ? scope + attemptSeparator + input.uploadAttemptId : scope;
    const id = randomUUID();
    const digest = createHash('sha256').update(input.bytes).digest();
    const candidate = {
        accountId: input.actorAccountId,
        id: createBoundHomePictureUploadId(id, input.bytes.byteLength, digest.toString('base64url')),
        path: `home-session-input-pictures/${id}-${digest.toString('hex')}`,
        writingReuseKey: writingPrefix + stagedScope,
        rejectedReuseKey: rejectedPrefix + scope,
        deleteIfUnrecorded: true,
    } as const;
    const captured = await writeAccountPrivateFileCandidate({
        ...candidate, bytes: input.bytes, storedSizeBytes: BigInt(input.bytes.byteLength),
    });
    try {
        const settled = await inTx(async tx => {
            if (sessionId !== null) {
                // A Session removed while its bytes were written has no staged upload. Removal and
                // this finalization use the same Session row boundary.
                await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [input.actorAccountId]);
                if (!await tx.session.findUnique({ where: { id: sessionId }, select: { id: true } })) return false;
            }
            return await settleAccountPrivateFileUploadInTx(tx, {
                accountId: input.actorAccountId, file: captured,
                writingReuseKey: candidate.writingReuseKey, reuseKey: stagedPrefix + stagedScope,
            }) === 'settled';
        }, { isolationLevel: 'ReadCommitted' });
        if (settled) {
            if (sessionId !== null || sweepBefore) {
                await retireUnboundHomeSessionInputPictures({
                    actorAccountId: input.actorAccountId, scope: input.scope, authentication: input.authentication,
                    keepUploadIds: [captured.id], sweepBefore, uploadAttemptId: input.uploadAttemptId,
                });
            }
            return { ok: true, uploadId: captured.id };
        }
    } catch (error) {
        await discardAfterRefusal(() => discardAccountPrivateFileCandidate(candidate));
        throw error;
    }
    await discardAfterRefusal(() => discardAccountPrivateFileCandidate(candidate));
    return { ok: false, error: 'session_input_picture_target_unavailable' };
}

/** Retire unused draft custody at the first upload or Start. Retained Sessions only retry rejected files. */
export async function retireUnboundHomeSessionInputPictures(input: PictureOwner & Readonly<{
    keepUploadIds?: readonly string[];
    sweepBefore?: Date;
    uploadAttemptId?: string;
}>): Promise<void> {
    const scope = requesterScope(input);
    const rejectedReuseKey = rejectedPrefix + scope;
    await discardAfterRefusal(async () => {
        const rows = await inTx(async tx => {
            const where = { accountId: input.actorAccountId, id: { notIn: [...(input.keepUploadIds ?? [])] } };
            if (input.scope.kind === 'creation') {
                // Claim before deleting bytes so a concurrent Pending bind can win or lose as a unit.
                const writing = writingPrefix + scope;
                const staged = stagedPrefix + scope;
                const currentAttempt = input.uploadAttemptId ? attemptSeparator + input.uploadAttemptId : null;
                await tx.uploadedFile.updateMany({
                    where: {
                        ...where,
                        ...(input.sweepBefore ? { createdAt: { lt: input.sweepBefore } } : {}),
                        OR: [...stagedKeyFilter(writing), ...stagedKeyFilter(staged)],
                        ...(currentAttempt ? { NOT: { reuseKey: { in: [writing + currentAttempt, staged + currentAttempt] } } } : {}),
                    },
                    data: { reuseKey: rejectedReuseKey },
                });
            }
            return await tx.uploadedFile.findMany({
                where: { ...where, reuseKey: rejectedReuseKey },
                select: { accountId: true, id: true, path: true, reuseKey: true },
            });
        }, { isolationLevel: 'ReadCommitted' });
        await deleteAccountPrivateFileUploads(rows);
    });
}

export async function discardStagedHomeSessionInputPicture(input: AuthenticatedPictureOwner & Readonly<{ uploadId: string }>): Promise<void> {
    if (input.scope.kind === 'session' && await readHomeSessionPictureTarget(input, input.scope.sessionId) === null) return;
    const scope = requesterScope(input);
    const stagedReuseKey = stagedPrefix + scope;
    const rejectedReuseKey = rejectedPrefix + scope;
    await discardAfterRefusal(async () => {
        const row = await db.uploadedFile.findFirst({
            where: { id: input.uploadId, accountId: input.actorAccountId,
                OR: [...stagedKeyFilter(stagedReuseKey), { reuseKey: rejectedReuseKey }] },
            select: { path: true, reuseKey: true },
        });
        if (row?.reuseKey) await discardAccountPrivateFileCandidate({
            accountId: input.actorAccountId, path: row.path, writingReuseKey: row.reuseKey, rejectedReuseKey,
        });
    });
}

async function readPictureCustodyForUpdateInTx(
    tx: Tx,
    ids: readonly string[],
    accountId: string,
): Promise<Array<{ reuseKey: string | null; storedSizeBytes: bigint | null }>> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'postgres') {
        return await tx.$queryRawUnsafe(
            'SELECT "reuseKey", "storedSizeBytes" FROM "UploadedFile" WHERE "accountId" = $1 AND "id" = ANY($2::text[]) ORDER BY "id" FOR UPDATE',
            accountId, ids,
        );
    }
    if (dialect === 'mysql') {
        return await tx.$queryRawUnsafe(
            'SELECT `reuseKey`, `storedSizeBytes` FROM `UploadedFile` WHERE `accountId` = ? AND `id` IN (' + ids.map(() => '?').join(', ') + ') ORDER BY `id` FOR UPDATE',
            accountId, ...ids,
        );
    }
    // SQLite's write transaction already holds its single writer lock.
    return await tx.uploadedFile.findMany({ where: { accountId, id: { in: [...ids] } }, select: { reuseKey: true, storedSizeBytes: true } });
}

/** Used inside the Pending admission transaction, after that owner has fenced the Session. */
export async function bindHomeSessionInputPicturesInTx(tx: Tx, input: PictureOwner & Readonly<{
    sessionId: string;
    localId: string;
    uploadIds: readonly string[];
    maxFileBytes: number;
}>): Promise<boolean> {
    if (input.uploadIds.length === 0) return true;
    if (new Set(input.uploadIds).size !== input.uploadIds.length
        || (input.scope.kind === 'session' && input.scope.sessionId !== input.sessionId)
        || !await isAccountPrivateFileUploadActiveInTx(tx, input.actorAccountId)) return false;
    const staged = stagedPrefix + requesterScope(input);
    const admitted = admittedReuseKey(input.sessionId, input.localId) + requesterSuffix(input);
    const where = { id: { in: [...input.uploadIds] }, accountId: input.actorAccountId };
    // Lock the set before validation: a draft discard can race admission, but
    // the batch either binds every picture or changes none.
    const rows = await readPictureCustodyForUpdateInTx(tx, input.uploadIds, input.actorAccountId);
    const maxFileBytes = BigInt(input.maxFileBytes);
    if (rows.length !== input.uploadIds.length || rows.some(row => (row.reuseKey !== staged && row.reuseKey !== admitted
        && !row.reuseKey?.startsWith(staged + attemptSeparator))
        || row.storedSizeBytes === null || row.storedSizeBytes <= 0n || row.storedSizeBytes > maxFileBytes)) {
        return false;
    }
    await tx.uploadedFile.updateMany({ where: { ...where, OR: stagedKeyFilter(staged) }, data: { reuseKey: admitted } });
    return true;
}

type AdmittedHomeSessionInputPicture = Readonly<{
    actorAccountId: string;
    sessionId: string;
    localId: string;
    uploadId: string;
    signal?: AbortSignal;
}>;

export async function readAdmittedHomeSessionInputPictureBytes(input: AdmittedHomeSessionInputPicture) {
    input.signal?.throwIfAborted();
    const admitted = admittedReuseKey(input.sessionId, input.localId);
    const row = await db.uploadedFile.findFirst({
        where: { id: input.uploadId, accountId: input.actorAccountId,
            OR: [{ reuseKey: admitted }, { reuseKey: { startsWith: admitted + ':visitor:' } }] },
        select: { path: true, storedSizeBytes: true },
    });
    if (!row || row.storedSizeBytes === null || row.storedSizeBytes <= 0n
        || row.storedSizeBytes > BigInt(MAX_ATTACHMENT_UPLOAD_FILE_BYTES_V1)) return null;
    let bytes: Uint8Array;
    try {
        bytes = await readPrivateFile(row.path);
    } catch {
        input.signal?.throwIfAborted();
        return null;
    }
    input.signal?.throwIfAborted();
    if (BigInt(bytes.byteLength) !== row.storedSizeBytes || !row.path.endsWith('-' + fingerprint(bytes))) return null;
    const mimeType = sniffSessionMediaImageMimeTypeV1(bytes);
    return mimeType ? { bytes, mimeType } : null;
}

export async function readAdmittedHomeSessionInputPicture(input: AdmittedHomeSessionInputPicture): Promise<AgentSessionVerifiedImageInput | null> {
    const picture = await readAdmittedHomeSessionInputPictureBytes(input);
    if (!picture) return null;
    return projectVerifiedHomeSessionInputPicture(picture);
}

export function projectVerifiedHomeSessionInputPicture({ bytes, mimeType }: NonNullable<
    Awaited<ReturnType<typeof readAdmittedHomeSessionInputPictureBytes>>
>): AgentSessionVerifiedImageInput {
    const base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    return { mimeType, url: `data:${mimeType};base64,${base64}` };
}

/** The Session owner calls this after its guarded deletion, before committing. */
export async function removeHomeSessionInputPictureCustodyInTx(tx: Tx, sessionIds: readonly string[]): Promise<void> {
    const unfinishedOrStagedPrefixes = [writingPrefix, stagedPrefix, rejectedPrefix];
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 2 * unfinishedOrStagedPrefixes.length + 1 })) {
        const scopes = ids.map(sessionId => reuseScope({ kind: 'session', sessionId }));
        const rows = await tx.uploadedFile.findMany({
            where: { OR: [
                { reuseKey: { in: scopes.flatMap(scope => unfinishedOrStagedPrefixes.map(prefix => prefix + scope)) } },
                ...scopes.flatMap(scope => unfinishedOrStagedPrefixes.map(prefix => ({
                    reuseKey: { startsWith: prefix + scope + ':visitor:' },
                }))),
                ...ids.map(sessionId => ({ reuseKey: { startsWith: admittedReusePrefix(sessionId) } })),
            ] },
            select: { accountId: true, id: true, path: true, reuseKey: true },
        });
        if (rows.length === 0) continue;
        const settledIds: string[] = [];
        const files = rows.map(row => {
            // The deleted Session cannot settle a writer. Keep its exact key so a late writer can also discard its file.
            if (row.reuseKey?.startsWith(writingPrefix)) return row;
            settledIds.push(row.id);
            return { ...row, reuseKey: removedSessionReuseKey };
        });
        for (const ids of portableQueryChunks({ values: settledIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            await tx.uploadedFile.updateMany({ where: { id: { in: [...ids] } }, data: { reuseKey: removedSessionReuseKey } });
        }
        afterTx(tx, () => discardAfterRefusal(() => deleteAccountPrivateFileUploads(files)));
    }
}
