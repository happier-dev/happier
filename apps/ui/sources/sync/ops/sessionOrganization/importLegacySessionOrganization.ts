import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { importLegacySessionOrganization as importLegacySessionOrganizationApi } from '@/sync/api/session/sessionOrganizationApi';
import type { ImportLegacySessionOrganizationRequest } from '@happier-dev/protocol/sessions/organization/mutations';

import { fetchAndApplySessionOrganizationSnapshot } from './fetchSessionOrganizationSnapshot';
import { captureSessionOrganizationDisplayWriter } from './sessionOrganizationDisplayEnvelope';

export type LegacySessionTagAssignmentImport = Readonly<{
    sessionId: string;
    tagIds: readonly string[];
}>;

export async function importLegacySessionOrganization(params: Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: ImportLegacySessionOrganizationRequest;
}>): Promise<void> {
    const displays = [...params.request.folders, ...params.request.tags, ...params.request.labels];
    const prepare = displays.some(row => row.display?.t === 'plain')
        ? (await captureSessionOrganizationDisplayWriter({ ...params, request: params.requestAtEndpoint })).prepare
        : (display: typeof displays[number]['display']) => display;
    const request: ImportLegacySessionOrganizationRequest = {
        ...params.request,
        folders: params.request.folders.map(folder => ({ ...folder, display: prepare(folder.display) })),
        tags: params.request.tags.map(tag => ({ ...tag, display: prepare(tag.display) })),
        labels: params.request.labels.map(label => ({ ...label, display: prepare(label.display) })),
    };
    await importLegacySessionOrganizationApi({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        request,
    });

    await fetchAndApplySessionOrganizationSnapshot({
        credentials: params.credentials,
        serverId: params.serverId,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        request: {
            includeFolders: true,
            includeTags: true,
            includeLabels: true,
            includeAllTagAssignments: true,
        },
    });
}
