import { describe, expect, it } from 'vitest';
import { connectedMetadataSourceNeedsCleanupV1, loadConnectedMetadataCatalogV1, type ConnectedMetadataLoadInputV1 } from './connectedMetadataCatalogV1.js';
import { openConnectedPresentationContentV1, sealConnectedPresentationContentV1, type ConnectedPresentationRecordV1,
    type ConnectedPresentationRowReadResponseV1Schema } from './connectedAccountPresentationRowsV1.js';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const subject = { kind: 'account' as const, account: { service, accountId: 'default' } };
const existing = { status: 'present' as const, revision: 4, content: { t: 'plain' as const, v: { v: 1 as const, entries: [{ v: 1 as const, subject, label: 'Newer' }] } } };
function input(): ConnectedMetadataLoadInputV1 {
    return { mode: 'plain', material: null, readPresentationRow: async () => existing,
        readAcknowledgementsRow: async () => ({ status: 'deleted', revision: 8 }) };
}

describe('connected metadata catalog destination authority', () => {
    it('opens the presentation-only catalog without reading acknowledgements', async () => {
        let acknowledgementReads = 0;
        const catalog = await loadConnectedMetadataCatalogV1({ ...input(),
            presentationOnly: true,
            readAcknowledgementsRow: async () => {
                acknowledgementReads++;
                return { status: 'absent' };
            },
        });
        expect(catalog).toMatchObject({
            presentation: { status: 'ready', revision: 4, entries: [{ subject, label: 'Newer' }] },
            acknowledgements: { status: 'loading' },
        });
        expect(acknowledgementReads).toBe(0);
    });

    it('keeps retained labels readable while deferring destination activation', async () => {
        let activate!: () => void;
        const usable = new Promise<void>(resolve => { activate = resolve; });
        let published!: (catalog: Awaited<ReturnType<typeof loadConnectedMetadataCatalogV1>>) => void;
        const projection = new Promise<Awaited<ReturnType<typeof loadConnectedMetadataCatalogV1>>>(resolve => { published = resolve; });
        const writes: unknown[] = [];
        const load = loadConnectedMetadataCatalogV1({ ...input(),
            readPresentationRow: async () => ({ status: 'absent' }),
            beforeMaintenance: async catalog => {
                if (catalog) published(catalog);
                await usable;
                return true;
            },
            transfer: {
                readSourceSnapshot: async () => ({ raw: { connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Retained label' } }, version: 12 }),
                readInventory: async () => ({ entities: [subject], agents: [] }),
                initializePresentation: async packet => { writes.push(packet); return { status: 'updated', revision: 1, cursor: 1 }; },
                initializeAcknowledgements: async () => { throw new Error('Deleted authority must not be reseeded'); },
                replaceSource: async () => ({ status: 'applied', settingsVersion: 13 }),
                normalizeHistory: async () => ({ status: 'complete' }),
            },
        });
        try {
            const first = await Promise.race([projection, load]);
            expect(writes).toHaveLength(0);
            expect(first).toMatchObject({
                presentation: { status: 'partial', revision: 'absent', entries: [{ subject, label: 'Retained label' }] },
                acknowledgements: { status: 'ready', revision: 8, entries: [] },
            });
        } finally { activate(); }
        expect(await load).toMatchObject({ presentation: { status: 'ready', revision: 1 }, cleanup: { status: 'complete' } });
        expect(writes).toMatchObject([{ expectedRevision: 'absent', sourceSettingsVersion: 12 }]);
    });

    it('skips the finished source pass for published rows only when the admitted raw Settings proves no retained root', async () => {
        const counts = { sourceReads: 0, historyPasses: 0, initialized: 0 };
        let raw: Record<string, unknown> = { connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Retained 0.2 label' } };
        let presentation: 'absent' | 'present' = 'present';
        const load = (rawSettings: () => Record<string, unknown> | undefined) => loadConnectedMetadataCatalogV1({ ...input(),
            readPresentationRow: async () => presentation === 'absent' ? { status: 'absent' } : existing,
            transfer: {
                needsSourceCleanup: () => connectedMetadataSourceNeedsCleanupV1({ rawSettings: rawSettings(), cleanupPending: false }),
                readSourceSnapshot: async () => { counts.sourceReads++; return { raw, version: 12 }; },
                readInventory: async () => ({ entities: [subject], agents: [] }),
                initializePresentation: async () => { counts.initialized++; presentation = 'present'; return { status: 'updated', revision: 4, cursor: 1 }; },
                initializeAcknowledgements: async () => { throw new Error('Deleted authority must not be reseeded'); },
                replaceSource: async value => { raw = { ...value.raw }; return { status: 'applied', settingsVersion: 13 }; },
                normalizeHistory: async () => { counts.historyPasses++; return { status: 'complete' }; },
            } });
        // Upgraded 0.2 data: the retained root is still in the admitted document.
        expect((await load(() => raw)).cleanup).toEqual({ status: 'complete' });
        expect(raw).toEqual({});
        expect(counts).toEqual({ sourceReads: 1, historyPasses: 1, initialized: 0 });
        // Already migrated: no source read or history pass.
        expect((await load(() => raw)).presentation).toMatchObject({ status: 'ready', revision: 4 });
        expect(counts).toEqual({ sourceReads: 1, historyPasses: 1, initialized: 0 });
        // An unknown document fails toward the source pass.
        await load(() => undefined);
        expect(counts.sourceReads).toBe(2);
        // An absent row still initializes from the source whatever the document says.
        presentation = 'absent';
        await load(() => raw);
        expect(counts).toMatchObject({ sourceReads: 3, initialized: 1 });
    });

    it('finishes pending history after contraction and skips history on the next clean read', async () => {
        let raw: Record<string, unknown> = {
            connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Retained label' },
            unrelatedPreference: true,
        };
        let version = 12;
        let history: 'pending' | 'finished' = 'pending';
        let cleanedHistory = false;
        const load = (sourceCleanupPending: boolean) => {
            const transfer = {
                sourceCleanupPending,
                needsSourceCleanup: () => connectedMetadataSourceNeedsCleanupV1({ rawSettings: raw, cleanupPending: sourceCleanupPending }),
                readSourceSnapshot: async () => ({ raw, version }),
                readInventory: async () => ({ entities: [subject], agents: [] }),
                initializePresentation: async () => { throw new Error('Present authority must not be reseeded'); },
                initializeAcknowledgements: async () => { throw new Error('Deleted authority must not be reseeded'); },
                replaceSource: async (value: { raw: Record<string, unknown> }) => {
                    raw = { ...value.raw };
                    return { status: 'applied' as const, settingsVersion: ++version };
                },
                normalizeHistory: async () => {
                    if (history === 'pending') return { status: 'cleanup-pending' as const, versions: [11] };
                    cleanedHistory = true;
                    return { status: 'complete' as const };
                },
            };
            return loadConnectedMetadataCatalogV1({ ...input(), transfer });
        };
        const first = await load(false);
        expect(first.cleanup).toEqual({ status: 'cleanup-pending', reason: 'history-incomplete' });
        expect(raw).toEqual({ unrelatedPreference: true });
        history = 'finished';
        const retry = await load(first.cleanup?.status === 'cleanup-pending');
        expect(retry).toMatchObject({ presentation: first.presentation, acknowledgements: first.acknowledgements, cleanup: { status: 'complete' } });
        expect(cleanedHistory).toBe(true);
        expect(version).toBe(13);

        cleanedHistory = false;
        expect((await load(false)).cleanup).toBeUndefined();
        expect(cleanedHistory).toBe(false);
    });

    it('skips history normalization when initialization removes no retained root', async () => {
        const run = async (version: number, raw: Record<string, unknown>) => {
            let historyCalls = 0;
            const result = await loadConnectedMetadataCatalogV1({
                mode: 'plain',
                material: null,
                readPresentationRow: async () => ({ status: 'absent' }),
                readAcknowledgementsRow: async () => ({ status: 'absent' }),
                transfer: {
                    readSourceSnapshot: async () => ({ raw, version }),
                    readInventory: async () => ({ entities: [], agents: [] }),
                    initializePresentation: async () => ({ status: 'updated', revision: 1, cursor: 1 }),
                    initializeAcknowledgements: async () => ({ status: 'updated', revision: 1, cursor: 1 }),
                    replaceSource: async () => ({ status: 'applied', settingsVersion: version + 1 }),
                    normalizeHistory: async () => { historyCalls++; return { status: 'complete' }; },
                },
            });
            return { result, historyCalls };
        };
        const emptyFresh = await run(0, {});
        expect(emptyFresh.result.cleanup).toEqual({ status: 'complete' });
        expect(emptyFresh.historyCalls).toBe(0);
        const existingHistory = await run(1, {});
        expect(existingHistory.result.cleanup).toEqual({ status: 'complete' });
        expect(existingHistory.historyCalls).toBe(0);
    });
    it('does not enumerate transfer inventory when the current Settings source has no connected metadata roots', async () => {
        let inventoryReads = 0;
        let raw: Record<string, unknown> = { unrelatedPreference: true };
        const load = () => loadConnectedMetadataCatalogV1({ ...input(), transfer: {
            readSourceSnapshot: async () => ({ raw, version: 12 }),
            readInventory: async () => { inventoryReads++; return { entities: [subject], agents: [] }; },
            initializePresentation: async () => { throw new Error('Present authority must not be reseeded'); },
            initializeAcknowledgements: async () => { throw new Error('Deleted authority must not be reseeded'); },
            replaceSource: async value => { raw = { ...value.raw }; return { status: 'applied', settingsVersion: 13 }; },
            normalizeHistory: async () => ({ status: 'complete' }),
        } });
        const initial = await load();
        expect(initial.presentation).toMatchObject({ status: 'ready', revision: 4 });
        expect(inventoryReads).toBe(0);
        raw = { ...raw, connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Retained legacy label' } };
        const maintained = await load();
        expect(inventoryReads).toBe(1);
        expect(maintained.presentation).toEqual(initial.presentation);
        expect(raw).toEqual({ unrelatedPreference: true });
        await load();
        expect(inventoryReads).toBe(1);
    });

    it.each(['plain', 'e2ee'] as const)('takes the names typed in 0.2 over once in a %s Account whose Settings hold no labels', async mode => {
        const material = mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const typed = { kind: 'account' as const, account: { service, accountId: 'fixture-alpha' } };
        let row: ReturnType<typeof ConnectedPresentationRowReadResponseV1Schema.parse> = { status: 'absent' };
        let inventory: 'offline' | 'answers' = 'offline';
        const written: ConnectedPresentationRecordV1[] = [];
        const load = () => loadConnectedMetadataCatalogV1({ ...input(), mode, material, readPresentationRow: async () => row, transfer: {
            readSourceSnapshot: async () => ({ raw: { unrelatedPreference: true }, version: 12 }),
            readInventory: async () => {
                if (inventory === 'offline') throw new Error('offline');
                return { entities: [subject, typed], agents: [] };
            },
            initializePresentation: async ({ record }) => {
                written.push(record);
                row = { status: 'present', revision: 1, content: sealConnectedPresentationContentV1({ record, mode, material,
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) };
                return { status: 'updated', revision: 1, cursor: 1 };
            },
            initializeAcknowledgements: async () => { throw new Error('Deleted authority must not be reseeded'); },
            replaceSource: async () => { throw new Error('Nothing to remove from Settings'); },
            normalizeHistory: async () => ({ status: 'complete' }),
        } });
        // Without the account list the names are not known yet: an empty row would lose them for good.
        expect((await load()).presentation).toMatchObject({ status: 'partial', revision: 'absent', diagnostics: [{ reason: 'inventory-unavailable' }] });
        expect(written).toEqual([]);
        inventory = 'answers';
        const names = { v: 1, entries: [{ v: 1, subject: typed, label: 'fixture-alpha' }] };
        expect((await load()).presentation).toMatchObject({ status: 'ready', revision: 1, entries: names.entries });
        if (row.status !== 'present') throw new Error('Expected a stored row');
        expect(openConnectedPresentationContentV1({ mode, material, content: row.content })).toEqual({ status: 'opened', record: names });
        // A name given or taken away in 0.3 stays as it is at every later start.
        row = { status: 'present', revision: 2, content: sealConnectedPresentationContentV1({ record: { v: 1, entries: [] }, mode, material,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) };
        expect((await load()).presentation).toMatchObject({ status: 'ready', revision: 2, entries: [] });
        expect(written).toHaveLength(1);
    });

    it('preserves sensitive row denial separately from transient transport failure and independent acknowledgement authority', async () => {
        for (const code of ['unauthorized', 'forbidden'] as const) {
            const catalog = await loadConnectedMetadataCatalogV1({ ...input(), readPresentationRow: async () => { throw { code }; } });
            expect(catalog.presentation).toEqual({ status: 'unavailable', reason: code });
            expect(catalog.acknowledgements).toEqual({ status: 'ready', entries: [], revision: 8, diagnostics: [] });
        }
        const transient = await loadConnectedMetadataCatalogV1({ ...input(), readPresentationRow: async () => { throw new Error('offline'); } });
        expect(transient.presentation).toEqual({ status: 'unavailable', reason: 'unreachable' });
    });

    it('retains present and deleted authority before optional source maintenance', async () => {
        const seen: string[] = [];
        const catalog = await loadConnectedMetadataCatalogV1({ ...input(),
            onReadyBeforeCleanup: async () => { seen.push('published'); },
            transfer: {
                readSourceSnapshot: async () => { seen.push('source'); throw new Error('offline'); },
                readInventory: async () => ({ entities: [subject], agents: [] }),
                initializePresentation: async () => { throw new Error('must not reseed'); },
                initializeAcknowledgements: async () => { throw new Error('must not reseed'); },
            } });
        expect(catalog.presentation).toEqual({ status: 'ready', entries: existing.content.v.entries, revision: 4, diagnostics: [] });
        expect(catalog.acknowledgements).toEqual({ status: 'ready', entries: [], revision: 8, diagnostics: [] });
        expect(seen).toEqual(['published', 'source']);
        expect(catalog.cleanup).toMatchObject({ status: 'cleanup-pending' });
    });

    it('keeps source when missing acknowledgement initialization loses Settings CAS', async () => {
        let sourceRemoved = false;
        let request: unknown;
        const reads = { presentation: 0, acknowledgements: 0 };
        const catalog = await loadConnectedMetadataCatalogV1({ ...input(),
            readPresentationRow: async () => { reads.presentation++; return existing; },
            readAcknowledgementsRow: async () => { reads.acknowledgements++; return { status: 'absent' }; },
            transfer: {
                readSourceSnapshot: async () => ({ version: 12, raw: { unknown: { preserve: true }, dismissedCLIWarnings: { global: { installation: false }, perMachine: {} } } }),
                readInventory: async () => ({ entities: [subject], agents: [] }),
                initializePresentation: async () => { throw new Error('existing presentation is authoritative'); },
                initializeAcknowledgements: async value => { request = value; return { status: 'settings-conflict', revision: 13 }; },
                replaceSource: async () => { sourceRemoved = true; return { status: 'applied', settingsVersion: 13 }; },
                normalizeHistory: async () => ({ status: 'complete' }),
            } });
        expect(request).toEqual({ record: { v: 1, entries: [{ v: 1, subject: { kind: 'warning', warningId: 'installation', scope: { kind: 'account' } }, acknowledged: false }] }, expectedRevision: 'absent', sourceSettingsVersion: 12 });
        expect(catalog.presentation.status).toBe('ready');
        expect(catalog.acknowledgements).toMatchObject({ status: 'partial', revision: 'absent', diagnostics: [{ reason: 'source-version-conflict' }] });
        expect(sourceRemoved).toBe(false);
        expect(reads).toEqual({ presentation: 1, acknowledgements: 2 });
    });

    it('activates complete labels independently and retires only admitted roots while preserving malformed acknowledgement and unrelated source data', async () => {
        let row: ReturnType<typeof ConnectedPresentationRowReadResponseV1Schema.parse> = { status: 'absent' };
        let source: Readonly<Record<string, unknown>> = { connectedServicesProfileLabelByKey: { 'openai-codex/default': 'Work' },
            connectedServicesDefaultAuthPoolAdoptionDismissedByKey: { unknown: true },
            unknown: { preserve: true } };
        let retiredRoots: readonly string[] = [];
        const reads = { presentation: 0, acknowledgements: 0 };
        const catalog = await loadConnectedMetadataCatalogV1({ ...input(),
            readPresentationRow: async () => { reads.presentation++; return row; },
            readAcknowledgementsRow: async () => { reads.acknowledgements++; return { status: 'absent' }; }, transfer: {
                readSourceSnapshot: async () => ({ raw: source, version: 12 }), readInventory: async () => ({ entities: [subject], agents: [] }),
                initializePresentation: async value => { row = { status: 'present', revision: 0, content: { t: 'plain', v: value.record } }; return { status: 'updated', revision: 0, cursor: 1 }; },
                initializeAcknowledgements: async () => { throw new Error('incomplete adoption may not activate'); },
                replaceSource: async value => { source = value.raw; return { status: 'applied', settingsVersion: 13 }; },
                normalizeHistory: async value => { retiredRoots = value.activeTransferredRoots; return { status: 'complete' }; },
            } });
        expect(catalog.presentation).toMatchObject({ status: 'ready', revision: 0, entries: [{ subject, label: 'Work' }] });
        expect(catalog.acknowledgements).toMatchObject({ status: 'partial', revision: 'absent' });
        expect(source).toEqual({ connectedServicesDefaultAuthPoolAdoptionDismissedByKey: { unknown: true },
            unknown: { preserve: true } });
        expect(retiredRoots).toEqual(['connectedServicesProfileLabelByKey']);
        expect(reads).toEqual({ presentation: 1, acknowledgements: 1 });
        expect(catalog.cleanup).toMatchObject({ status: 'cleanup-pending' });
    });

    it('initializes absent presentation and acknowledgements in parallel and publishes acknowledged updated receipts without re-reading', async () => {
        const reads = { presentation: 0, acknowledgements: 0 };
        let inFlight = 0;
        let maxInFlight = 0;
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
        let started = 0;
        const trackInit = async (revision: number) => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            started++;
            if (started === 2) releaseFirst();
            await firstGate;
            inFlight--;
            return { status: 'updated' as const, revision, cursor: revision };
        };
        const catalog = await loadConnectedMetadataCatalogV1({
            mode: 'plain',
            material: null,
            readPresentationRow: async () => {
                reads.presentation++;
                if (reads.presentation > 1) throw new Error('must not re-read acknowledged presentation write');
                return { status: 'absent' };
            },
            readAcknowledgementsRow: async () => {
                reads.acknowledgements++;
                if (reads.acknowledgements > 1) throw new Error('must not re-read acknowledged acknowledgements write');
                return { status: 'absent' };
            },
            transfer: {
                readSourceSnapshot: async () => ({ raw: {}, version: 1 }),
                readInventory: async () => ({ entities: [], agents: [] }),
                initializePresentation: async () => trackInit(1),
                initializeAcknowledgements: async () => trackInit(2),
                normalizeHistory: async () => ({ status: 'complete' }),
            },
        });
        expect(maxInFlight).toBe(2);
        expect(reads).toEqual({ presentation: 1, acknowledgements: 1 });
        expect(catalog.presentation).toEqual({ status: 'ready', entries: [], revision: 1, diagnostics: [] });
        expect(catalog.acknowledgements).toEqual({ status: 'ready', entries: [], revision: 2, diagnostics: [] });
    });
});
