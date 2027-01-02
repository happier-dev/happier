import { describe, expect, it } from 'vitest';

import {
    BIREFNET_GENERAL_MODEL_PACK_ID,
    BIREFNET_LITE_MODEL_PACK_ID,
    getModelPackCatalogEntry,
    listModelPackCatalogEntries,
} from '@happier-dev/protocol/modelPacks/catalog';
import { DaemonVoiceInferenceModelStatusSchema, type DaemonVoiceInferenceModelStatus } from '@happier-dev/protocol/daemon/voiceInference';

import { buildLocalModelRows } from './buildLocalModelRows';

const STT_PACK = listModelPackCatalogEntries('stt_sherpa')[0]!.packId;
const MEMORY_PACK = listModelPackCatalogEntries('transformers_onnx').find(entry => entry.task === 'feature-extraction')!.packId;

function status(packId: string, overrides: Partial<DaemonVoiceInferenceModelStatus> = {}) {
    const entry = getModelPackCatalogEntry(packId)!;
    return DaemonVoiceInferenceModelStatusSchema.parse({
        packId, pluginIdentity: null, kind: entry.kind, task: entry.task, model: entry.model, version: null,
        executionSupport: ['daemon'], runtimeFamily: entry.runtimeFamily, runtimeSupported: true,
        installState: 'not_installed', progress: null, lastError: null, updatedAtMs: 0, ...overrides,
    });
}

describe('buildLocalModelRows', () => {
    it('shows verified published speech bytes and licence terms while omitting unknown metadata', () => {
        const facts = [
            ['kokoro-82m-v1.0-onnx-q8-wasm', 186_129_644],
            ['sherpa-onnx-streaming-zipformer-en-2023-06-26', 72_703_581],
            ['sherpa-onnx-streaming-zipformer-en-20M-2023-02-17', 43_696_431],
            ['sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', 670_498_712],
        ] as const;
        const groups = buildLocalModelRows({ statuses: facts.map(([packId]) => status(packId)) });
        for (const [packId, sizeBytes] of facts) {
            const license = getModelPackCatalogEntry(packId)!.license!;
            expect(groups.available.find(model => model.row.packId === packId), packId)
                .toMatchObject({ sizeBytes, licenseLabel: license.title, licenseUrl: license.url });
        }
        const unknown = buildLocalModelRows({ statuses: [status('kokoro-en-v0_19', { installState: 'installed' })] });
        expect(unknown.installed[0]).toMatchObject({ sizeBytes: null, licenseLabel: null });
        expect(unknown.installedBytes).toBeNull();
    });

    it('offers published models when browsing without a target and preserves reported legacy installs', () => {
        const unpublished = listModelPackCatalogEntries().find(entry => entry.publicationStatus === 'unavailable')!;
        const browsing = buildLocalModelRows({ statuses: [], catalogOnly: true });

        expect(browsing.available.map(model => model.row.packId)).toContain(BIREFNET_GENERAL_MODEL_PACK_ID);
        expect(browsing.available.map(model => model.row.packId)).not.toContain(unpublished.packId);
        expect(browsing.operable).toBe(false);

        const installed = buildLocalModelRows({ statuses: [status(unpublished.packId, { installState: 'installed' })] });
        expect(installed.installed.map(model => model.row.packId)).toContain(unpublished.packId);
    });

    it('offers removal of a retained public pack whose runtime and task are unknown', () => {
        const packId = 'dev.happier.example/retained';
        const retained = status(STT_PACK, {
            packId, pluginIdentity: { pluginId: 'dev.happier.example', packId: 'retained' },
            kind: null, task: undefined, model: 'retained', runtimeFamily: null, runtimeSupported: false,
            installState: 'installed',
        });
        const rows = buildLocalModelRows({ statuses: [retained] });
        expect(rows.installed).toEqual([expect.objectContaining({
            task: null,
            row: expect.objectContaining({ packId, removal: 'common.remove', canInstall: false }),
        })]);
        expect(rows.available.some(model => model.row.packId === packId)).toBe(false);
    });

    it('splits every task into installed and available with catalog sizes and the installed footprint', () => {
        const entry = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID)!;
        if (!('manifest' in entry)) throw new Error('Expected the pinned image pack');
        const groups = buildLocalModelRows({ statuses: [
            status(entry.packId, { installState: 'installed', version: entry.manifest.version }),
            status(STT_PACK, { installState: 'installed' }),
            status(BIREFNET_GENERAL_MODEL_PACK_ID),
            status(MEMORY_PACK),
        ] });

        expect(groups.installed.map(model => model.row.packId)).toEqual([BIREFNET_LITE_MODEL_PACK_ID, STT_PACK]);
        expect(groups.available.map(model => model.row.packId)).toEqual(
            expect.arrayContaining([BIREFNET_GENERAL_MODEL_PACK_ID, MEMORY_PACK]));
        const lite = groups.installed[0]!;
        expect(lite).toMatchObject({
            task: 'background-removal', sizeBytes: 98_451_949 + 81 + 389, removalBytes: 98_451_949 + 81 + 389,
            licenseLabel: getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID)!.license!.title,
        });
        expect(groups.available.find(model => model.row.packId === BIREFNET_GENERAL_MODEL_PACK_ID))
            .toMatchObject({ task: 'background-removal', sizeBytes: getModelPackCatalogEntry(BIREFNET_GENERAL_MODEL_PACK_ID)!.sizeBytes });
        expect(groups.installedBytes).toBe(entry.sizeBytes! + getModelPackCatalogEntry(STT_PACK)!.sizeBytes!);
        expect(groups.available.every(model => model.row.canInstall)).toBe(true);
    });

    it('shows installed Kokoro and Parakeet catalog facts without claiming exact removal bytes', () => {
        const packs = [
            getModelPackCatalogEntry('kokoro-82m-v1.0-onnx-q8-wasm')!,
            getModelPackCatalogEntry('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8')!,
        ];
        const statuses = packs.map(pack => status(pack.packId, { installState: 'installed' }));
        const groups = buildLocalModelRows({ statuses });
        for (const pack of packs) {
            expect.soft(groups.installed.find(model => model.row.packId === pack.packId)).toMatchObject({
                sizeBytes: pack.sizeBytes, removalBytes: null,
                licenseLabel: pack.license!.title, licenseUrl: pack.license!.url,
            });
        }
        expect(groups.installedBytes).toBe(856_628_356);
    });

    it('omits unverified image metadata even alongside installed speech with a published size', () => {
        const pack = getModelPackCatalogEntry(BIREFNET_LITE_MODEL_PACK_ID)!;
        if (!('manifest' in pack)) throw new Error('Expected the pinned image pack');
        for (const version of ['0.5.0', null]) {
            const groups = buildLocalModelRows({ statuses: [
                status(pack.packId, { installState: 'installed', version }),
                status('kokoro-82m-v1.0-onnx-q8-wasm', { installState: 'installed' }),
                status('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8', { installState: 'installed' }),
            ] });
            expect.soft(groups.installed[0]).toMatchObject({
                sizeBytes: null, removalBytes: null, licenseLabel: null,
            });
            expect.soft(groups.installed[0]?.licenseUrl).toBeUndefined();
            expect.soft(groups.installedBytes).toBeNull();
        }
    });

    it('keeps a downloading pack under Available with its progress and cancel-able state', () => {
        const groups = buildLocalModelRows({ statuses: [
            status(BIREFNET_GENERAL_MODEL_PACK_ID, { installState: 'installing', progress: {
                phase: 'downloading', progress: 0.45, bytesDownloaded: 212_400_000, totalBytes: 470_000_000, message: null,
            } }),
        ] });
        const general = groups.available.find(model => model.row.packId === BIREFNET_GENERAL_MODEL_PACK_ID)!;
        expect(general.row).toMatchObject({ state: 'downloading', progress: 0.45 });
        expect(general).toMatchObject({
            sizeBytes: getModelPackCatalogEntry(BIREFNET_GENERAL_MODEL_PACK_ID)!.sizeBytes,
            downloadedBytes: 212_400_000,
            totalBytes: 470_000_000,
        });
        expect(groups.installed).toEqual([]);
    });

    it('keeps last-known rows in place while the Machine cannot answer, with every operation withdrawn', () => {
        const groups = buildLocalModelRows({ statusUnavailable: true, statuses: [
            status(BIREFNET_LITE_MODEL_PACK_ID, { installState: 'installed' }),
        ] });
        expect(groups.installed.map(model => model.row.packId)).toEqual([BIREFNET_LITE_MODEL_PACK_ID]);
        expect(groups.operable).toBe(false);
        expect([...groups.installed, ...groups.available].some(model => model.row.canInstall)).toBe(false);
    });
});
