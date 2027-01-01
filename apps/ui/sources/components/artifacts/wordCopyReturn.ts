import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ARTIFACT_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { isJsonObject, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1 } from '@happier-dev/protocol/plugins/openableContent';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';

import { createPluginSurfaceHostApiError } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { decodeBase64 } from '@/encryption/base64';
import { randomUUID } from '@/platform/randomUUID';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { requestOpenResource } from '@/utils/url/openResource';

/** `sha256` is the letter's own, whatever was corrected in the copy before this change. */
type WordCopy = Readonly<{ artifactId: string; revision: string; sha256: string; afterSha256: string }>;

type WordCopyMount = Readonly<{
    file: Readonly<{ workspaceId: string; machineId: string; path: string }>;
    content: PluginSurfaceOpenableContentBinding;
    scope: ServerAccountScope;
    signal?: AbortSignal;
    isCurrent: () => boolean;
}>;

/** The change waiting on this page, when the file is a copy of a kept letter. */
function readWordCopy(result: JsonValue, file: WordCopyMount['file']): (WordCopy & { changeId: string }) | null {
    if (!isJsonObject(result) || result.kind !== 'review' || result.state !== 'prepared' || !isJsonObject(result.change)) return null;
    const { changeId, source, after } = result.change;
    if (typeof changeId !== 'string' || !isJsonObject(source) || !isJsonObject(source.keptFrom) || !isJsonObject(after)
        || source.workspaceId !== file.workspaceId || source.machineId !== file.machineId || source.path !== file.path) return null;
    const { artifactId, revision, sha256 } = source.keptFrom;
    return typeof artifactId === 'string' && typeof revision === 'string' && typeof sha256 === 'string' && typeof after.sha256 === 'string'
        ? { changeId, artifactId, revision, sha256, afterSha256: after.sha256 } : null;
}

function keepsChange(request: PluginUiHostApiRequestEnvelopeV1, changeId: string): boolean {
    const input = isJsonObject(request.payload) ? request.payload.input : undefined;
    return isJsonObject(input) && input.changeId === changeId && isJsonObject(input.operation) && input.operation.kind === 'keep';
}

/**
 * Saves the edited copy as the letter's next version. The computer that made the edit only names the letter:
 * nothing is saved unless the letter still stands at the version and the bytes the copy was made from.
 */
async function saveCopyInLetter({ artifactId, revision, sha256, afterSha256 }: WordCopy, mount: WordCopyMount,
    signal: AbortSignal | undefined): Promise<string | null> {
    const { content, scope } = mount;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const readLetter = async () => {
            const artifact = await account.readArtifact(artifactId, { fresh: true, prepareRecipientKeys: false, signal });
            const blob = ArtifactBlobReferenceV1Schema.safeParse(artifact?.body);
            // Our own save, also when only its answer was lost.
            return { artifact, blob, saved: artifact?.bodyVersion === Number(revision) + 1 && blob.data?.sha256 === afterSha256 };
        };
        const { artifact, blob, saved: savedBefore } = await readLetter();
        if (!artifact) return 'not_found';
        if (savedBefore) return null;
        if (!artifact.isDecrypted || !artifact.rawHeader || !blob.success || artifact.bodyVersion === undefined) return 'artifact_content_unavailable';
        if (String(artifact.bodyVersion) !== revision || blob.data.sha256 !== sha256) return 'version_mismatch';

        const stat = await content.stat({ signal });
        if (stat.status !== 'ready') return 'office_content_unavailable';
        const opened = await content.read({ ref: content.ref, expectedRevision: stat.revision, maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1 }, { signal });
        if (opened.status !== 'ready' || opened.content.kind !== 'base64') return 'office_content_unavailable';
        const bytes = decodeBase64(opened.content.base64);
        if (hashArtifactBinaryContent(bytes) !== afterSha256) return 'version_mismatch';
        if (signal?.aborted || !mount.isCurrent()) return 'aborted';

        const uploadHandle = randomUUID();
        const { executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
        const answer = executeDefaultActionInCapturedAccount(account, ARTIFACT_UPDATE_ACTION_ID_V1, {
            artifactId: artifact.id, uploadHandle, header: artifact.rawHeader,
            expectedRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
        }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, expectedAccountId: scope.accountId, signal,
            artifactBinaryTransfer: { consume: subject => subject.artifactId === artifact.id && subject.uploadHandle === uploadHandle
                ? { bytes, mime: blob.data.mime } : undefined },
        });
        const saved = await answer.catch(error => ({ ok: false as const, errorCode: readActionErrorCodeV1(error) }));
        if (!saved.ok) {
            const after = await readLetter().catch(() => null);
            return after?.saved ? null : saved.errorCode ?? 'office_edit_unavailable';
        }
        if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(saved.result).success) return 'approval_required';
        return ArtifactActionOutputSchemasV1[ARTIFACT_UPDATE_ACTION_ID_V1].safeParse(saved.result).success ? null : 'office_edit_unavailable';
    } finally {
        account.dispose();
    }
}

/** Keep on a colleague's copy of a kept letter puts the change into the letter, and then opens the letter. */
export function createWordCopyReturn(mount: WordCopyMount) {
    let shown: ReturnType<typeof readWordCopy> = null;
    return async (request: PluginUiHostApiRequestEnvelopeV1, signal: AbortSignal | undefined,
        execute: () => Promise<JsonValue>): Promise<JsonValue> => {
        const copy = shown;
        if (!copy || !keepsChange(request, copy.changeId)) {
            const result = await execute();
            if (isJsonObject(result) && result.kind === 'review') shown = readWordCopy(result, mount.file);
            return result;
        }
        const failure = await saveCopyInLetter(copy, mount, signal)
            .catch(error => readActionErrorCodeV1(error) ?? 'office_edit_unavailable');
        if (failure) return createPluginSurfaceHostApiError(failure);
        // The letter is saved. If the computer can't put its note away now, Keep finds the letter saved the next time.
        await execute().catch(() => null);
        shown = null;
        if (mount.isCurrent()) {
            await requestOpenResource({ kind: 'artifact', artifactId: copy.artifactId }, { serverId: mount.scope.serverId, accountScope: mount.scope });
        }
        return { kind: 'kept' };
    };
}
