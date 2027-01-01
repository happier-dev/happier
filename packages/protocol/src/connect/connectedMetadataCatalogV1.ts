import type { ConnectedMetadataCleanupV1 } from "./connectedAccountPresentationSchemasV1.js";
export { ConnectedMetadataCleanupV1Schema } from "./connectedAccountPresentationSchemasV1.js";
export type { ConnectedMetadataCleanupV1 } from "./connectedAccountPresentationSchemasV1.js";
import * as z from '../zodRuntimePolicy.js';
import { createAccountScopedStoredContentHistoryReader, type AccountScopedContentCryptoMaterial, type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import { resolveCatalogRowInitializationV1 } from '../account/settings/catalogRowInitialization.js';
import { transferredAccountSettingsSourceNeedsCleanupV1 } from '../account/settings/accountSettingsLegacyCleanup.js';
import { type ConnectedPresentationRecordV1, type ConnectedAcknowledgementsRecordV1, type ConnectedPresentationCatalogSnapshotV1, type ConnectedAcknowledgementsCatalogSnapshotV1, type LegacyConnectedMetadataInventoryV1, type ConnectedPresentationRowReadResponseV1Schema, type ConnectedAcknowledgementsRowReadResponseV1Schema, type ConnectedMetadataRowMutationResponseV1Schema, openConnectedPresentationContentV1, CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_CIPHER_KIND_V1, openConnectedAcknowledgementsContentV1, readLegacyConnectedMetadataV1, CONNECTED_PRESENTATION_SOURCE_ROOTS_V1, CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1, type ConnectedMetadataDiagnosticV1 } from './connectedAccountPresentationRowsV1.js';

export type ConnectedMetadataCatalogV1 = Readonly<{
    presentation: ConnectedPresentationCatalogSnapshotV1; acknowledgements: ConnectedAcknowledgementsCatalogSnapshotV1;
    cleanup?: ConnectedMetadataCleanupV1;
}>;
const CONNECTED_METADATA_SOURCE_ROOTS_V1 = [...CONNECTED_PRESENTATION_SOURCE_ROOTS_V1, ...CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1] as const;
/** Every host decides published rows' remaining source pass from its admitted raw Settings document. */
export function connectedMetadataSourceNeedsCleanupV1(input: Readonly<{
    rawSettings: Readonly<Record<string, unknown>> | null | undefined; cleanupPending: boolean;
}>): boolean {
    return transferredAccountSettingsSourceNeedsCleanupV1({ ...input, sourceRoots: CONNECTED_METADATA_SOURCE_ROOTS_V1 });
}
export type ConnectedMetadataSourceTransferV1 = Readonly<{
    sourceCleanupPending?: boolean;
    /** A current source owner can prove cleanup unnecessary; absent rows still initialize. */
    needsSourceCleanup?(): boolean;
    readSourceSnapshot(): Promise<Readonly<{ raw: Readonly<Record<string, unknown>>; version: number }>>;
    readInventory(): Promise<LegacyConnectedMetadataInventoryV1>;
    initializePresentation(input: Readonly<{ record: ConnectedPresentationRecordV1; expectedRevision: 'absent'; sourceSettingsVersion: number }>): Promise<z.infer<typeof ConnectedMetadataRowMutationResponseV1Schema>>;
    initializeAcknowledgements(input: Readonly<{ record: ConnectedAcknowledgementsRecordV1; expectedRevision: 'absent'; sourceSettingsVersion: number }>): Promise<z.infer<typeof ConnectedMetadataRowMutationResponseV1Schema>>;
    replaceSource?(input: Readonly<{ raw: Readonly<Record<string, unknown>>; expectedVersion: number }>): Promise<
        Readonly<{ status: 'applied'; settingsVersion: number }> | Readonly<{ status: 'conflict'; currentSettingsVersion: number }>
        | Readonly<{ status: 'outcomeUnknown'; lastKnownSettingsVersion: number }> | Readonly<{ status: 'rejected' }>>;
    normalizeHistory?(input: Readonly<{ activeTransferredRoots: readonly string[] }>): Promise<Readonly<{ status: 'complete' }> | Readonly<{ status: 'cleanup-pending'; versions: readonly number[] }>>;
}>;
export type ConnectedMetadataLoadInputV1 = Readonly<{
    mode: 'plain' | 'e2ee'; material: AccountScopedContentCryptoMaterial | null; readPredecessorHistory?: ReadAccountScopedPredecessorHistory; signal?: AbortSignal;
    presentationOnly?: boolean;
    readPresentationRow(): Promise<z.infer<typeof ConnectedPresentationRowReadResponseV1Schema>>;
    readAcknowledgementsRow(): Promise<z.infer<typeof ConnectedAcknowledgementsRowReadResponseV1Schema>>;
    transfer?: ConnectedMetadataSourceTransferV1;
    onReadyBeforeCleanup?: (catalog: ConnectedMetadataCatalogV1) => Promise<void>;
    /** Allow an observing host to publish retained rows and wait before activation or cleanup. */
    beforeMaintenance?: (retainedProjection?: ConnectedMetadataCatalogV1) => Promise<boolean>;
    hasPendingCleanup?: () => boolean;
}>;
type PresentationRead = z.infer<typeof ConnectedPresentationRowReadResponseV1Schema>;
type AcknowledgementsRead = z.infer<typeof ConnectedAcknowledgementsRowReadResponseV1Schema>;
type RowTransportFailure = Readonly<{ status: 'transport-unavailable'; reason: string }>;
type MetadataRows = Readonly<{
    presentation: PresentationRead | RowTransportFailure;
    acknowledgements: AcknowledgementsRead | RowTransportFailure;
}>;
function transportFailureReason(error: unknown): string {
    return error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.length > 0
        ? error.code : 'unreachable';
}
async function readRow<T>(read: () => Promise<T>): Promise<T | RowTransportFailure> {
    try { return await read(); }
    catch (error) { return { status: 'transport-unavailable', reason: transportFailureReason(error) }; }
}
async function readRows(input: ConnectedMetadataLoadInputV1, observed: Partial<MetadataRows> = {}): Promise<MetadataRows> {
    const [presentation, acknowledgements] = await Promise.all([
        observed.presentation ?? readRow(() => input.readPresentationRow()),
        observed.acknowledgements ?? readRow(() => input.readAcknowledgementsRow()),
    ]);
    return { presentation, acknowledgements };
}
type ContentHistoryReader = ReturnType<typeof createAccountScopedStoredContentHistoryReader>;
async function presentationSnapshot(input: ConnectedMetadataLoadInputV1, history: ContentHistoryReader, row: PresentationRead | RowTransportFailure): Promise<ConnectedPresentationCatalogSnapshotV1> {
    if (row.status === 'transport-unavailable') return { status: 'unavailable', reason: row.reason };
    if (row.status === 'absent') return { status: 'unavailable', reason: 'authority-not-confirmed' };
    if (row.status === 'deleted') return { status: 'ready', entries: [], revision: row.revision, diagnostics: [] };
    if (row.status !== 'present') return { status: 'unavailable', reason: row.status };
    const opened = await history.open({ ...input, kind: CONNECTED_PRESENTATION_ACCOUNT_CIPHER_KIND_V1, content: row.content },
        predecessorHistory => openConnectedPresentationContentV1({ ...input, content: row.content, predecessorHistory }));
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    if (opened.status === 'unavailable') return opened;
    if (opened.status === 'partial') return { status: 'partial', entries: opened.record.entries, revision: row.revision, diagnostics: opened.diagnostics };
    return { status: 'ready', entries: opened.record.entries, revision: row.revision, diagnostics: [] };
}
async function acknowledgementSnapshot(input: ConnectedMetadataLoadInputV1, history: ContentHistoryReader, row: AcknowledgementsRead | RowTransportFailure): Promise<ConnectedAcknowledgementsCatalogSnapshotV1> {
    if (row.status === 'transport-unavailable') return { status: 'unavailable', reason: row.reason };
    if (row.status === 'absent') return { status: 'unavailable', reason: 'authority-not-confirmed' };
    if (row.status === 'deleted') return { status: 'ready', entries: [], revision: row.revision, diagnostics: [] };
    if (row.status !== 'present') return { status: 'unavailable', reason: row.status };
    const opened = await history.open({ ...input, kind: CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_CIPHER_KIND_V1, content: row.content },
        predecessorHistory => openConnectedAcknowledgementsContentV1({ ...input, content: row.content, predecessorHistory }));
    if (input.signal?.aborted) return { status: 'unavailable', reason: 'cancelled' };
    if (opened.status === 'unavailable') return opened;
    if (opened.status === 'partial') return { status: 'partial', entries: opened.record.entries, revision: row.revision, diagnostics: opened.diagnostics };
    return { status: 'ready', entries: opened.record.entries, revision: row.revision, diagnostics: [] };
}
function unavailable(reason: string): ConnectedMetadataCatalogV1 {
    return { presentation: { status: 'unavailable', reason }, acknowledgements: { status: 'unavailable', reason } };
}
export function connectedMetadataDiagnosticsForRootsV1(diagnostics: readonly ConnectedMetadataDiagnosticV1[], roots: readonly string[]) {
    return diagnostics.filter(diagnostic => roots.includes(diagnostic.root) || diagnostic.root === 'inventory' || diagnostic.root === 'accountSettings');
}
/** Present or versioned-deleted rows stay authoritative; each absent catalog initializes in its own CAS. */
export async function loadConnectedMetadataCatalogV1(input: ConnectedMetadataLoadInputV1): Promise<ConnectedMetadataCatalogV1> {
    const history = createAccountScopedStoredContentHistoryReader(input.readPredecessorHistory);
    try {
        return await readConnectedMetadataCatalog(input, history);
    } finally {
        history.dispose();
    }
}

async function readConnectedMetadataCatalog(input: ConnectedMetadataLoadInputV1, history: ContentHistoryReader): Promise<ConnectedMetadataCatalogV1> {
    if (input.signal?.aborted) return unavailable('cancelled');
    if (input.mode === 'plain' && input.material !== null) return unavailable('account-mode-mismatch');
    if (input.mode === 'e2ee' && input.material === null) return unavailable('encryption-material-unavailable');
    let rows: MetadataRows;
    if (input.presentationOnly && (!input.transfer || input.transfer.needsSourceCleanup?.() === false)) {
        const presentation = await readRow(() => input.readPresentationRow());
        if (input.signal?.aborted) return unavailable('cancelled');
        // A missing destination may still require the admitted Settings transfer.
        // Without maintenance, the presentation status suffices even for absence.
        if (presentation.status !== 'absent' || !input.transfer) {
            return { presentation: await presentationSnapshot(input, history, presentation), acknowledgements: { status: 'loading' } };
        }
        rows = await readRows(input, { presentation });
    } else {
        rows = await readRows(input);
    }
    if (input.signal?.aborted) return unavailable('cancelled');
    let catalog: ConnectedMetadataCatalogV1 = { presentation: await presentationSnapshot(input, history, rows.presentation),
        acknowledgements: await acknowledgementSnapshot(input, history, rows.acknowledgements) };
    if (!input.transfer) return catalog;
    const transfer = input.transfer;
    const missingPresentation = rows.presentation?.status === 'absent';
    const missingAcknowledgements = rows.acknowledgements?.status === 'absent';
    const published = !missingPresentation && !missingAcknowledgements;
    if (published) {
        await input.onReadyBeforeCleanup?.(catalog);
        if (input.hasPendingCleanup?.() || transfer.needsSourceCleanup?.() === false) return catalog;
        if (input.beforeMaintenance && !await input.beforeMaintenance()) return catalog;
        if (input.signal?.aborted) return unavailable('cancelled');
    }
    let source: Awaited<ReturnType<ConnectedMetadataSourceTransferV1['readSourceSnapshot']>>;
    try { source = await transfer.readSourceSnapshot(); }
    catch {
        return { ...catalog,
            ...(missingPresentation ? { presentation: { status: 'partial' as const, entries: [], revision: 'absent' as const, diagnostics: [{ root: CONNECTED_PRESENTATION_SOURCE_ROOTS_V1[0], reason: 'source-unavailable' }] } } : {}),
            ...(missingAcknowledgements ? { acknowledgements: { status: 'partial' as const, entries: [], revision: 'absent' as const, diagnostics: [{ root: CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1[0], reason: 'source-unavailable' }] } } : {}),
            cleanup: { status: 'cleanup-pending', reason: 'source-unavailable' } };
    }
    if (input.signal?.aborted) return unavailable('cancelled');
    let inventory: LegacyConnectedMetadataInventoryV1 = { entities: [], agents: [] };
    let inventoryUnavailable = false;
    const hasRetainedMetadata = [...CONNECTED_PRESENTATION_SOURCE_ROOTS_V1, ...CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1].some(root => Object.hasOwn(source.raw, root));
    // The first presentation row also takes the names 0.2 kept as account ids, with or without stored labels.
    if (missingPresentation || hasRetainedMetadata) {
        try { inventory = await transfer.readInventory(); } catch { inventoryUnavailable = true; }
    }
    if (input.signal?.aborted) return unavailable('cancelled');
    const retained = readLegacyConnectedMetadataV1(source.raw, inventory);
    const presentationDiagnostics = connectedMetadataDiagnosticsForRootsV1(retained.diagnostics, CONNECTED_PRESENTATION_SOURCE_ROOTS_V1);
    const acknowledgementDiagnostics = connectedMetadataDiagnosticsForRootsV1(retained.diagnostics, CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1);
    if (inventoryUnavailable) {
        if (missingPresentation || Object.hasOwn(source.raw, CONNECTED_PRESENTATION_SOURCE_ROOTS_V1[0])) presentationDiagnostics.push({ root: CONNECTED_PRESENTATION_SOURCE_ROOTS_V1[0], reason: 'inventory-unavailable' });
        if (Object.hasOwn(source.raw, CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1[0])) acknowledgementDiagnostics.push({ root: CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1[0], reason: 'inventory-unavailable' });
    }
    const withRetainedRows = (projection: ConnectedMetadataCatalogV1, presentationFailure?: string,
        acknowledgementFailure?: string): ConnectedMetadataCatalogV1 => ({
        ...projection,
        ...(rows.presentation.status === 'absent' && projection.presentation.status !== 'ready' ? { presentation: {
            status: 'partial' as const, entries: retained.presentation.entries, revision: 'absent' as const,
            diagnostics: presentationDiagnostics.length ? presentationDiagnostics : [{ root: CONNECTED_PRESENTATION_SOURCE_ROOTS_V1[0], reason: presentationFailure ?? 'authority-not-confirmed' }],
        } } : {}),
        ...(rows.acknowledgements.status === 'absent' && projection.acknowledgements.status !== 'ready' ? { acknowledgements: {
            status: 'partial' as const, entries: retained.acknowledgements.entries, revision: 'absent' as const,
            diagnostics: acknowledgementDiagnostics.length ? acknowledgementDiagnostics : [{ root: CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1[0], reason: acknowledgementFailure ?? 'authority-not-confirmed' }],
        } } : {}),
    });
    if (!published && input.beforeMaintenance) {
        const projection = withRetainedRows(catalog);
        if (!await input.beforeMaintenance(projection)) return projection;
        if (input.signal?.aborted) return unavailable('cancelled');
    }
    let presentationFailure: string | undefined;
    let acknowledgementFailure: string | undefined;
    const initializePresentation = missingPresentation && presentationDiagnostics.length === 0;
    const initializeAcknowledgements = missingAcknowledgements && acknowledgementDiagnostics.length === 0;
    const [presentationOutcome, acknowledgementOutcome] = await Promise.all([
        initializePresentation
            ? resolveCatalogRowInitializationV1({
                initialize: () => transfer.initializePresentation({ record: retained.presentation, expectedRevision: 'absent', sourceSettingsVersion: source.version }),
                onUpdated: revision => ({ status: 'ready' as const, entries: retained.presentation.entries, revision, diagnostics: [] as const }),
                reread: async () => (await readRows(input, { acknowledgements: rows.acknowledgements })).presentation,
                isAborted: () => Boolean(input.signal?.aborted),
                onAborted: () => ({ status: 'transport-unavailable' as const, reason: 'cancelled' }),
            })
            : Promise.resolve(null),
        initializeAcknowledgements
            ? resolveCatalogRowInitializationV1({
                initialize: () => transfer.initializeAcknowledgements({ record: retained.acknowledgements, expectedRevision: 'absent', sourceSettingsVersion: source.version }),
                onUpdated: revision => ({ status: 'ready' as const, entries: retained.acknowledgements.entries, revision, diagnostics: [] as const }),
                reread: async () => (await readRows(input, { presentation: rows.presentation })).acknowledgements,
                isAborted: () => Boolean(input.signal?.aborted),
                onAborted: () => ({ status: 'transport-unavailable' as const, reason: 'cancelled' }),
            })
            : Promise.resolve(null),
    ]);
    if (input.signal?.aborted) return unavailable('cancelled');
    if (presentationOutcome) {
        if (presentationOutcome.status === 'initialized') {
            catalog = { ...catalog, presentation: presentationOutcome.value };
        } else {
            if (presentationOutcome.threw) presentationFailure = 'unreachable';
            else if (presentationOutcome.receipt && presentationOutcome.receipt.status !== 'conflict') {
                presentationFailure = presentationOutcome.receipt.status === 'settings-conflict' ? 'source-version-conflict' : presentationOutcome.receipt.status;
            }
            rows = { ...rows, presentation: presentationOutcome.value };
            catalog = { ...catalog, presentation: await presentationSnapshot(input, history, presentationOutcome.value) };
        }
    }
    if (acknowledgementOutcome) {
        if (acknowledgementOutcome.status === 'initialized') {
            catalog = { ...catalog, acknowledgements: acknowledgementOutcome.value };
        } else {
            if (acknowledgementOutcome.threw) acknowledgementFailure = 'unreachable';
            else if (acknowledgementOutcome.receipt && acknowledgementOutcome.receipt.status !== 'conflict') {
                acknowledgementFailure = acknowledgementOutcome.receipt.status === 'settings-conflict' ? 'source-version-conflict' : acknowledgementOutcome.receipt.status;
            }
            rows = { ...rows, acknowledgements: acknowledgementOutcome.value };
            catalog = { ...catalog, acknowledgements: await acknowledgementSnapshot(input, history, acknowledgementOutcome.value) };
        }
    }
    catalog = withRetainedRows(catalog, presentationFailure, acknowledgementFailure);
    if (!published) await input.onReadyBeforeCleanup?.(catalog);
    if (input.hasPendingCleanup?.()) return catalog;
    const raw = { ...source.raw };
    const activeRoots: string[] = [];
    let pending: ConnectedMetadataCleanupV1 | undefined;
    for (const [snapshot, roots] of [[catalog.presentation, CONNECTED_PRESENTATION_SOURCE_ROOTS_V1], [catalog.acknowledgements, CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1]] as const) {
        if (snapshot.status !== 'ready') { pending = { status: 'cleanup-pending', reason: 'incomplete-catalog' }; continue; }
        for (const root of roots) {
            if (connectedMetadataDiagnosticsForRootsV1(retained.diagnostics, [root]).length || (inventoryUnavailable && root !== CONNECTED_ACKNOWLEDGEMENTS_SOURCE_ROOTS_V1[1] && Object.hasOwn(raw, root))) {
                pending = { status: 'cleanup-pending', reason: 'source-unavailable' }; continue;
            }
            delete raw[root]; activeRoots.push(root);
        }
    }
    if (input.signal?.aborted) return { ...catalog, cleanup: { status: 'cleanup-pending', reason: 'cancelled' } };
    if (JSON.stringify(raw) !== JSON.stringify(source.raw)) {
        if (!transfer.replaceSource) return { ...catalog, cleanup: { status: 'cleanup-pending', reason: 'source-unavailable' } };
        try {
            const receipt = await transfer.replaceSource({ raw, expectedVersion: source.version });
            if (receipt.status !== 'applied') return { ...catalog, cleanup: { status: 'cleanup-pending', reason: receipt.status === 'conflict' ? 'source-conflict' : 'source-unavailable' } };
        } catch { return { ...catalog, cleanup: { status: 'cleanup-pending', reason: 'source-unavailable' } }; }
    }
    if (activeRoots.length > 0 && transferredAccountSettingsSourceNeedsCleanupV1({
        rawSettings: source.raw, sourceRoots: activeRoots, cleanupPending: transfer.sourceCleanupPending === true,
    })) {
        if (!transfer.normalizeHistory) pending = { status: 'cleanup-pending', reason: 'history-incomplete' };
        else try {
            const history = await transfer.normalizeHistory({ activeTransferredRoots: activeRoots });
            if (history.status !== 'complete') pending = { status: 'cleanup-pending', reason: 'history-incomplete' };
        } catch { pending = { status: 'cleanup-pending', reason: 'history-incomplete' }; }
    }
    return { ...catalog, cleanup: pending ?? { status: 'complete' } };
}
