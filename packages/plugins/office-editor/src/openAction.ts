import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';

import { admitArtifactOfficeDocument, artifactSourceUnavailable } from './artifactDocument.js';
import { startCollaboraHolder } from './collaboraHolder.js';
import { OFFICE_EDITOR_FORMATS, OFFICE_EDITOR_PURPOSE, OFFICE_EDITOR_WORKSPACE_SERVICE, readOfficeEditorDestination, readOfficeService, readServerBase } from './connection.js';
import {
    OFFICE_EDITOR_AWAITING_READ_PHASE, OFFICE_EDITOR_HOLDER_READ_PHASE, OFFICE_EDITOR_REVIEW_PHASE,
    type OfficeEditorOpenInput, type OfficeEditorOutcome,
} from './openContract.js';
import { readOfficeEditorFormat } from './openFormat.js';
import { admitWorkspaceOfficeDocument } from './workspaceDocument.js';

const providerUnavailable = 'office_editor_provider_unavailable';

function readParentOrigin(value: string): string | undefined {
    if (value === 'tauri://localhost') return value;
    const url = readServerBase(value);
    return url?.origin === value ? value : undefined;
}

/** The owner's reason code for the log. Its message can hold an address, so it stays out. */
function readReasonCode(error: unknown): string {
    if (!(error instanceof Error)) return typeof error;
    const code = 'rpcErrorCode' in error ? error.rpcErrorCode : 'code' in error ? error.code : undefined;
    return typeof code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,79}$/u.test(code) ? code : error.name;
}

export async function openOfficeDocument(input: OfficeEditorOpenInput, context: PluginInvocationContext): Promise<OfficeEditorOutcome> {
    const operation = context.operation;
    const requester = context.requesterAccount;
    if (!requester || !operation?.accept || !operation.documentListener) {
        throw new PluginError({ code: 'office_editor_present_user_required' });
    }
    const listener = operation.documentListener;
    const parentOrigin = readParentOrigin(input.parentOrigin);
    const destination = readOfficeEditorDestination(input.destination, parentOrigin);
    if ('code' in destination || !parentOrigin) {
        return { kind: 'refused', code: 'code' in destination ? destination.code : 'office_editor_parent_origin_invalid',
            edition: input.edition, review: { title: input.title, destination: 'Unavailable' } };
    }
    const reviewedServer = destination.server;
    // The operation may expose reviewed facts. The confidential WOPI launch is only ever accepted.
    const review = { title: input.title, destination: reviewedServer.href };
    const refused = (code: string): OfficeEditorOutcome => ({ kind: 'refused', code, edition: input.edition, review });
    const reportPhase = (phase: string) => operation.update({ phase, label: 'Office editor', review });
    if (input.source.kind === 'artifact' && !context.chosenMachine?.requesterOwned) return refused(artifactSourceUnavailable);
    reportPhase(OFFICE_EDITOR_REVIEW_PHASE);
    let accounts;
    try {
        accounts = await context.services.connectedAccounts.listAccounts({ purpose: OFFICE_EDITOR_PURPOSE }, { signal: context.signal });
    } catch (error) {
        context.signal.throwIfAborted();
        if (isPluginError(error)) return refused(error.code);
        throw error;
    }
    const selectedAccount = QualifiedConnectedAccountRefSchema.safeParse(input.selection);
    if (!selectedAccount.success) return refused(providerUnavailable);
    const selection = selectedAccount.data;
    const service = readOfficeService(selection);
    if (service !== OFFICE_EDITOR_WORKSPACE_SERVICE.localId) return refused(providerUnavailable);
    // Collabora enrollment uses the normalized server base as its account ID.
    if (readServerBase(selection.accountId)?.href !== reviewedServer.href) return refused('office_editor_account_not_connected');
    const matches = accounts.accounts.filter(({ account }) => account.accountId === selection.accountId
        && readOfficeService(account) === service);
    if (matches.length > 1) return refused('office_editor_account_ambiguous');
    const state = matches[0]?.state;
    if (state === 'reconnectRequired' || state === 'expired') return refused('office_editor_account_reconnect_required');
    if (state !== 'connected') return refused('office_editor_account_not_connected');
    const source = input.source;
    let fileName: string;
    let document;
    if (source.kind === 'workspaceFile') {
        fileName = source.path.split(/[\\/]/u).at(-1) ?? '';
        if (!OFFICE_EDITOR_FORMATS.some(format => fileName.toLowerCase().endsWith(`.${format}`))) {
            return refused('office_editor_format_unsupported');
        }
        if (context.chosenMachine?.machineId !== source.machineId) return refused('workspace_target_unavailable');
        document = await admitWorkspaceOfficeDocument(context, source, input.edition.sha256, review);
    } else {
        try {
            document = await admitArtifactOfficeDocument(context, source, input.edition, review);
            fileName = document.fileName;
        } catch (error) {
            context.signal.throwIfAborted();
            if (isPluginError(error)) return refused(error.code);
            throw error;
        }
    }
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
            requester: { id: requester.accountId, name: input.authorName ?? 'Happier' }, canDownload: input.canDownload, ownerId: requester.accountId },
    }).catch(error => {
        context.signal.throwIfAborted();
        if (isPluginError(error)) return refused(error.code);
        context.services.logger.warn('Office editor route could not be opened', { reason: readReasonCode(error) });
        throw new PluginError({ code: 'office_editor_document_route_unavailable' });
    });
    if ('kind' in holder) return holder;
    try {
        operation.accept(holder.launch);
        return { ...await holder.settled, review };
    } finally {
        await holder.close().catch(() => context.services.logger.warn('Office editor route cleanup failed'));
    }
}
