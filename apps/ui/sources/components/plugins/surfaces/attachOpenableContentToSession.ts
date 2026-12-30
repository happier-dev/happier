import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    AttachOpenableContentToSessionRequestV1Schema,
    HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
    type AttachOpenableContentToSessionResultV1,
} from '@happier-dev/protocol/plugins/openableContent';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { WorkspaceManifestRelativePathSchema } from '@happier-dev/protocol/workspaces/manifestSchema';

import { admitAttachmentDraftSources } from '@/components/sessions/attachments/attachmentDraftAdmission';
import { uploadAttachmentDraftsToSession } from '@/components/sessions/attachments/uploadAttachmentDraftsToSession';
import { resolveAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { appendToSessionDraft } from '@/components/sessions/composer/appendToSessionDraft';
import { decodeBase64 } from '@/encryption/base64';
import { readMachineRows } from '@/sync/api/machines/machineRowsApi';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { isMachineReachable } from '@/sync/domains/machines/reachability/machineReachability';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionAcceptedWorkspaceRef } from '@/sync/domains/session/sessionAcceptedWorkspace';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { storage } from '@/sync/domains/state/storage';
import { serverFetch } from '@/sync/http/client';
import { readMachineControlTargetForSessionAuthority } from '@/sync/ops/sessionMachineTarget';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiMethodHandler } from './createPluginSurfaceHostApi';
import type { PluginSurfaceOpenableContentBinding } from './pluginSurfaceOpenableContent';

export function createAttachOpenableContentToSessionHandler(input: Readonly<{
    binding: PluginSurfaceOpenableContentBinding;
    scope: ServerAccountScope;
    confirmCopy: (target: Readonly<{
        sessionId: string;
        machineId: string;
        sessionTitle: string;
        computerName: string;
        ownerName: string | null;
    }>, signal?: AbortSignal) => Promise<boolean>;
    isCurrent?: () => boolean;
}>): PluginSurfaceHostApiMethodHandler {
    const { binding, scope } = input;
    return async (envelope, options) => {
        const parsed = AttachOpenableContentToSessionRequestV1Schema.safeParse(envelope.payload);
        if (!parsed.success || binding.ref.kind !== 'artifact' || parsed.data.ref.kind !== binding.ref.kind
            || parsed.data.ref.handle !== binding.ref.handle) return createPluginSurfaceHostApiError('invalid_payload');
        const request = parsed.data;
        const signal = options?.signal;
        const isCurrent = () => !signal?.aborted && input.isCurrent?.() !== false;
        if (!isCurrent()) return { status: 'cancelled' };
        const { sessionId } = request;
        if (!sessionId) {
            // With one's own computer at hand the page keeps its ordinary way into a message.
            const own = storage.getState().machineListByServerId[scope.serverId]?.some(machine => !machine.isShared && isMachineReachable(scope, machine));
            return { status: own ? 'ownComputer' : 'chooseSession' };
        }
        const sessionTarget = { ...scope, sessionId };
        try {
            return await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch, signal },
                async (authority): Promise<AttachOpenableContentToSessionResultV1> => {
                    const { session, target } = await readMachineControlTargetForSessionAuthority({
                        authority, sessionId, signal, isCurrent,
                    });
                    if (!target) return { status: 'unavailable', errorCode: 'session_machine_unavailable' };
                    const machine = await readMachineRows({
                        request: authority.request, readTransport: authority.readTransport, machineIds: [target.machineId], includeAccessClass: true, signal,
                    });
                    const custodian = machine.get(target.machineId)?.access?.custodian;
                    if (!isCurrent()) return { status: 'cancelled' };
                    if (!custodian) return { status: 'unavailable', errorCode: 'machine_access_unavailable' };
                    if (custodian.accountId === scope.accountId) return { status: 'ownComputer' };
                    const confirmedTarget = { sessionId, machineId: target.machineId };
                    const computerName = getSessionMachineLabel({
                        machineId: target.machineId,
                        machine: resolveServerScopedMachine(storage.getState(), scope.serverId, target.machineId),
                        session: readSessionOwnerMetadataView(session) ?? {},
                    });
                    if (!await input.confirmCopy({
                        ...confirmedTarget, computerName, ownerName: custodian.displayName?.trim() || null, sessionTitle: sessionDisplayTitle(session, scope.serverId),
                    }, signal) || !isCurrent()) return { status: 'cancelled' };
                    const state = storage.getState();
                    const workspace = readSessionAcceptedWorkspaceRef(session, scope, state);
                    if (!workspace || isManagedWorkspaceRefV2(workspace) || workspace.machineId !== target.machineId) {
                        return { status: 'unavailable', errorCode: 'session_workspace_unavailable' };
                    }

                    const opened = await binding.read({
                        ref: request.ref, expectedRevision: request.expectedRevision, maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
                    }, options);
                    if (!isCurrent() || opened.status === 'cancelled') return { status: 'cancelled' };
                    if (opened.status === 'changed') return { status: 'changed' };
                    if (opened.status !== 'ready' || opened.content.kind !== 'base64') {
                        return { status: 'unavailable', errorCode: 'errorCode' in opened ? opened.errorCode : 'openable_content_unavailable' };
                    }
                    const bytes = decodeBase64(opened.content.base64);
                    if (hashArtifactBinaryContent(bytes) !== request.sha256) return { status: 'changed' };
                    const source = { kind: 'memory' as const, bytes, name: request.name, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
                    const settings = readAccountSettingsForScope({
                        scope, focusedScope: getActiveServerAccountScope(), focusedSettings: state.settings,
                    });
                    const config = { ...resolveAttachmentsUploadConfig(settings), uploadLocation: 'workspace' as const };
                    const [admitted] = admitAttachmentDraftSources({ sources: [source], maxFileBytes: config.maxFileBytes }).drafts;
                    if (!admitted) return { status: 'unavailable', errorCode: 'attachment_too_large' };

                    const { sync } = await import('@/sync/sync');
                    const transferContext = sync.getSessionAttachmentTransferContext(confirmedTarget.sessionId, {
                        purpose: 'attachmentUpload', target: sessionTarget, machineId: confirmedTarget.machineId,
                    });
                    if (!transferContext) return { status: 'unavailable', errorCode: 'session_attachment_unavailable' };
                    let draft = admitted;
                    const { uploaded: [attachment] } = await uploadAttachmentDraftsToSession({
                        sessionId: confirmedTarget.sessionId, sessionTarget, transferContext, drafts: [draft], config, signal,
                        applyDraftPatch: (_id, patch) => { draft = { ...draft, ...patch }; },
                    });
                    if (!isCurrent()) return { status: 'cancelled' };
                    if (!attachment || attachment.sha256 !== request.sha256) return { status: 'changed' };
                    const absolutePath = resolveMachineAbsolutePath({
                        rootPath: target.basePath, requestPath: attachment.path, pathKind: 'workspace_entry',
                    });
                    const relativePath = resolvePathRelativeToRoot({
                        path: absolutePath, root: workspace.rootPath, preservePathSpelling: true,
                    });
                    const path = WorkspaceManifestRelativePathSchema.safeParse(relativePath);
                    if (!path.success) return { status: 'unavailable', errorCode: 'session_workspace_unavailable' };
                    const appended = await appendToSessionDraft({ sessionTarget, items: [{ kind: 'file', source, draft }] });
                    if (appended.status !== 'applied') {
                        return { status: 'unavailable', errorCode: appended.status === 'invalidOperation' ? appended.reason : appended.status };
                    }
                    if (!isCurrent()) return { status: 'cancelled' };
                    return { status: 'attached', workspaceId: workspace.id, machineId: confirmedTarget.machineId, path: path.data, sha256: request.sha256 };
                });
        } catch (error) {
            return isCurrent() ? { status: 'unavailable', errorCode: readActionErrorCodeV1(error) ?? 'attachment_upload_unavailable' }
                : { status: 'cancelled' };
        }
    };
}
