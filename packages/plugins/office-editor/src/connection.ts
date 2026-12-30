import type { ConnectedAccountActionFormSelectionV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';

export const OFFICE_EDITOR_PLUGIN_ID = 'happier.office-editor';
export const OFFICE_EDITOR_WORKSPACE_SERVICE = { pluginId: OFFICE_EDITOR_PLUGIN_ID, localId: 'collabora' } as const;
export const OFFICE_EDITOR_SERVICES = [OFFICE_EDITOR_WORKSPACE_SERVICE.localId] as const;
export type OfficeEditorSelection = ConnectedAccountActionFormSelectionV1;
export type OfficeEditorService = typeof OFFICE_EDITOR_SERVICES[number];
export const OFFICE_EDITOR_PURPOSE = 'office-editor';
export const OFFICE_EDITOR_AUTH_MODE = 'server';
export const OFFICE_EDITOR_SERVER_FIELD = 'server';

const docx = 'docx';
const xlsx = 'xlsx';
const pptx = 'pptx';
export const OFFICE_EDITOR_FORMATS = [docx, xlsx, pptx] as const;
export type OfficeEditorFormat = typeof OFFICE_EDITOR_FORMATS[number];

export function readOfficeService(ref: ConnectedAccountRef): OfficeEditorService | undefined {
    if (ref.service.pluginId !== OFFICE_EDITOR_PLUGIN_ID) return;
    return OFFICE_EDITOR_SERVICES.find(service => service === ref.service.localId);
}

export function readServerBase(value: string): URL | undefined {
    try {
        const url = new URL(value);
        if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password && !url.search && !url.hash) return url;
    } catch {
        return undefined;
    }
}

export const OFFICE_EDITOR_HTTPS_REQUIRED = 'office_editor_https_required';
export const OFFICE_EDITOR_CONNECTION_UNAVAILABLE = 'office_editor_connection_unavailable';

export function readOfficeEditorDestination(value: unknown):
    | Readonly<{ server: URL }>
    | Readonly<{ code: typeof OFFICE_EDITOR_HTTPS_REQUIRED | typeof OFFICE_EDITOR_CONNECTION_UNAVAILABLE }> {
    const server = typeof value === 'string' ? readServerBase(value) : undefined;
    if (!server) return { code: OFFICE_EDITOR_CONNECTION_UNAVAILABLE };
    if (server.protocol !== 'https:') return { code: OFFICE_EDITOR_HTTPS_REQUIRED };
    return { server };
}
