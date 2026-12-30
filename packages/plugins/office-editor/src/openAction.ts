import { admitWorkspaceOfficeDocument } from '@happier-dev/plugins-document-previews/office-write';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { startCollaboraHolder } from './collaboraHolder.js';
import { OFFICE_EDITOR_CONNECTION_UNAVAILABLE, OFFICE_EDITOR_FORMATS, OFFICE_EDITOR_PURPOSE, OFFICE_EDITOR_WORKSPACE_SERVICE, readOfficeEditorDestination, readOfficeService, readServerBase } from './connection.js';
import {
    OFFICE_EDITOR_AWAITING_READ_PHASE, OFFICE_EDITOR_HOLDER_READ_PHASE, OFFICE_EDITOR_REVIEW_PHASE,
    type OfficeEditorOpenInput, type OfficeEditorOutcome,
} from './openContract.js';
import { readOfficeEditorFormat } from './openFormat.js';

const providerUnavailable = 'office_editor_provider_unavailable';

function readParentOrigin(value: string): string | undefined {
    if (value === 'tauri://localhost') return value;
    const url = readServerBase(value);
    return url?.origin === value ? value : undefined;
}

export async function openOfficeDocument(input: OfficeEditorOpenInput, context: PluginInvocationContext): Promise<OfficeEditorOutcome> {
    const operation = context.operation;
    const requester = context.requesterAccount;
    if (!requester || !operation?.accept || !operation.documentListener) {
        throw new PluginError({ code: 'office_editor_present_user_required' });
    }
    const listener = operation.documentListener;
    const destination = readOfficeEditorDestination(input.destination);
    const parentOrigin = readParentOrigin(input.parentOrigin);
    if ('code' in destination || !parentOrigin || destination.server.origin === parentOrigin) {
        return { kind: 'refused', code: 'code' in destination ? destination.code : OFFICE_EDITOR_CONNECTION_UNAVAILABLE,
            edition: input.edition, review: { title: input.title, destination: 'Unavailable' } };
    }
    const reviewedServer = destination.server;
    // The operation may expose reviewed facts. The confidential WOPI launch is only ever accepted.
    const review = { title: input.title, destination: reviewedServer.href };
    const refused = (code: string): OfficeEditorOutcome => ({ kind: 'refused', code, edition: input.edition, review });
    const reportPhase = (phase: string) => operation.update({ phase, label: 'Office editor', review });
    reportPhase(OFFICE_EDITOR_REVIEW_PHASE);
    const accounts = await context.services.connectedAccounts.listAccounts({ purpose: OFFICE_EDITOR_PURPOSE }, { signal: context.signal })
        .catch(error => { if (!isPluginError(error)) throw error; return null; });
    const selected = accounts?.accounts.filter(account => account.state === 'connected'
        && account.connectedAccountBases.some(base => readServerBase(base)?.href === reviewedServer.href));
    if (!selected || selected.length !== 1) return refused(OFFICE_EDITOR_CONNECTION_UNAVAILABLE);
    const service = readOfficeService(selected[0].account);
    if (service !== OFFICE_EDITOR_WORKSPACE_SERVICE.localId) return refused(providerUnavailable);
    if (input.source.kind !== 'workspaceFile') return refused('office_editor_artifact_source_unavailable');
    const fileName = input.source.path.split(/[\\/]/u).at(-1) ?? '';
    if (!OFFICE_EDITOR_FORMATS.some(format => fileName.toLowerCase().endsWith(`.${format}`))) {
        return refused('office_editor_format_unsupported');
    }
    if (context.chosenMachine?.machineId !== input.source.machineId) return refused('workspace_target_unavailable');
    const document = await admitWorkspaceOfficeDocument(context, input.source, input.edition.sha256, review);
    if (document.opened.head.revision !== input.edition.revision) return refused('version_mismatch');
    const format = readOfficeEditorFormat(fileName, document.opened.bytes);
    if (format === 'office_editor_format_unsupported' || format === 'office_editor_macro_content') return refused(format);

    reportPhase(OFFICE_EDITOR_AWAITING_READ_PHASE);
    const holder = await startCollaboraHolder({
        opened: document.opened,
        lifetime: context.signal,
        isRequesterCurrent: listener.isRequesterCurrent,
        publish: port => listener.publish({ port }),
        onRead: () => {
            try { reportPhase(OFFICE_EDITOR_HOLDER_READ_PHASE); }
            catch { context.services.logger.warn('Office editor read progress could not be reported'); }
        },
        write: async (bytes, expected) => {
            const writtenFormat = readOfficeEditorFormat(fileName, bytes);
            if (writtenFormat !== format) return { ok: false, reason: writtenFormat === 'office_editor_macro_content'
                ? writtenFormat : 'office_editor_format_unsupported' };
            return document.write(bytes, expected);
        },
        review: { server: reviewedServer.href, format, title: fileName, parentOrigin,
            requester: { id: requester.accountId, name: requester.accountId }, ownerId: requester.accountId },
    }).catch(error => {
        context.signal.throwIfAborted();
        if (isPluginError(error) && error.code === OFFICE_EDITOR_CONNECTION_UNAVAILABLE) return null;
        throw new PluginError({ code: 'office_editor_document_route_unavailable' });
    });
    if (!holder) return refused(OFFICE_EDITOR_CONNECTION_UNAVAILABLE);
    try {
        operation.accept(holder.launch);
        return { ...await holder.settled, review };
    } finally {
        await holder.close().catch(() => context.services.logger.warn('Office editor route cleanup failed'));
    }
}
