import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { upsertSessionOrganizationFolder as upsertSessionOrganizationFolderApi } from '@/sync/api/session/sessionOrganizationApi';
import { buildSessionOrganizationServerKey } from '@/sync/domains/session/organization';
import { getStorage } from '@/sync/domains/state/storageStore';
import { sessionOrganizationStoreFor } from './sessionOrganizationAccountStore';
import type { UiSessionOrganizationFolder } from '@/sync/domains/session/organization';
import type { SessionOrganizationFolderWriteRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import { createSessionOrganizationOpaqueId } from './sessionOrganizationIdAllocation';
import {
    openSessionOrganizationFolderDisplay,
    prepareSessionOrganizationDisplayEnvelopeForWrite,
} from './sessionOrganizationDisplayEnvelope';

type ConcreteSessionOrganizationFolderRequest = SessionOrganizationFolderWriteRequest & {
    folderId: string;
};

function readCurrentFolderIds(serverId: string): Set<string> {
    const state = getStorage().getState();
    const ids = new Set<string>();
    for (const [key, folder] of Object.entries(state.sessionOrganizationFoldersByFolderKey)) {
        if (key === buildSessionOrganizationServerKey(serverId, folder.folderId)) ids.add(folder.folderId);
    }
    return ids;
}

export function allocateSessionOrganizationFolderId(serverId: string): string {
    return createSessionOrganizationOpaqueId({ prefix: 'folder', usedIds: readCurrentFolderIds(serverId) });
}

export async function upsertSessionFolder(params: Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    assertCurrent?: () => void;
    request: SessionOrganizationFolderWriteRequest;
}>): Promise<UiSessionOrganizationFolder> {
    params.assertCurrent?.();
    const request: ConcreteSessionOrganizationFolderRequest = {
        ...params.request,
        folderId: params.request.folderId ?? allocateSessionOrganizationFolderId(params.serverId),
        display: await prepareSessionOrganizationDisplayEnvelopeForWrite({
            credentials: params.credentials,
            serverId: params.serverId,
            serverUrl: params.serverUrl,
            envelope: params.request.display,
            request: params.requestAtEndpoint,
        }),
    };
    params.assertCurrent?.();
    const response = await upsertSessionOrganizationFolderApi({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        request,
    });
    const folder = await openSessionOrganizationFolderDisplay({
        credentials: params.credentials,
        serverId: params.serverId,
        serverUrl: params.serverUrl,
        request: params.requestAtEndpoint,
        folder: response.folder,
    });
    params.assertCurrent?.();
    // The existing Folder change publishes the repaired group together. Applying only
    // the moved row here would briefly sort it against the siblings' old keys.
    if (!request.sortKeyRepairs) {
        const store = sessionOrganizationStoreFor(params);
        const recordId = store.upsertSessionOrganizationFolderOptimistic(params.serverId, folder);
        store.commitSessionOrganizationOptimistic(recordId);
    }
    return folder;
}
