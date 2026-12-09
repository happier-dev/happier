import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StoredSessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createUsageSessionWidgetPresets, createUsageWidgetPresets, USAGE_WIDGET_PRESET_IDS, type UsageWidgetPresetId } from './usageWidgetPresets';
import { readSessionListRenderableSourceMetadata } from '@/sync/domains/session/listing/sessionListRenderable';

describe('W51-C Usage presets, session metadata parse cache & secondary preload importer contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('reuses stable preset arrays across fresh names objects with identical strings and rebuilds on real change', () => {
        const makeNames = (overview = 'Overview') => Object.fromEntries(
            USAGE_WIDGET_PRESET_IDS.map((id) => [id, id === 'overview' ? overview : `Label:${id}`]),
        ) as Record<UsageWidgetPresetId, string>;

        const first = createUsageWidgetPresets(makeNames('Overview'));
        const second = createUsageWidgetPresets(makeNames('Overview'));
        // Cost contract: distinct names object references with identical strings return the exact same cached array!
        expect(second).toBe(first);

        const changedName = createUsageWidgetPresets(makeNames('Summary'));
        expect(changedName).not.toBe(first);
        expect(changedName.find((p) => p.id === 'overview')?.name).toBe('Summary');

        const changedMetric = createUsageWidgetPresets(makeNames('Overview'), { initialMetric: 'cost' });
        expect(changedMetric).not.toBe(first);
        expect(createUsageWidgetPresets(makeNames('Overview'), { initialMetric: 'cost' })).toBe(changedMetric);

        const sessionA = createUsageSessionWidgetPresets('Session');
        const sessionB = createUsageSessionWidgetPresets('Session');
        expect(sessionB).toBe(sessionA);
        expect(createUsageSessionWidgetPresets('Run')).not.toBe(sessionA);
    });

    it('caches StoredSessionSharedMetadataV1Schema.safeParse across repeated layout-1 metadata reads for the same object', () => {
        const safeParseSpy = vi.spyOn(StoredSessionSharedMetadataV1Schema, 'safeParse');
        const metadata = {
            v: 1,
            agentPresentation: { agentId: 'claude' },
        };
        const ownerMetadataView = {
            name: 'Owner Title',
            path: '/tmp/repo',
            host: 'devbox',
        };
        const session = {
            metadata: metadata as never,
            metadataLayoutVersion: 1,
            ownerMetadataView: ownerMetadataView as never,
            accessLevel: 'admin' as const,
            access: undefined,
        };

        for (let i = 0; i < 5; i += 1) {
            const resolved = readSessionListRenderableSourceMetadata(session);
            expect(resolved?.flavor).toBe('claude');
        }
        // Cost contract: 5 reads of the same layout-1 metadata object parse the Zod schema only ONCE!
        expect(safeParseSpy).toHaveBeenCalledTimes(1);

        // A new metadata object reference MUST parse freshly.
        const freshMetadata = { ...metadata, agentPresentation: { agentId: 'codex' } };
        const updated = readSessionListRenderableSourceMetadata({ ...session, metadata: freshMetadata as never });
        expect(updated?.flavor).toBe('codex');
        expect(safeParseSpy).toHaveBeenCalledTimes(2);
    });

    it('detaches static cold-boot preload imports for TranscriptSendToSessionModal and PhoneMainTabLine', () => {
        const sendToModalPath = path.resolve(
            process.cwd(),
            'sources/components/sessions/transcript/messageSelection/openTranscriptSendToSessionModal.ts',
        );
        const sendToModalSource = fs.readFileSync(sendToModalPath, 'utf8');
        expect(sendToModalSource).not.toMatch(/import\s+\{[^}]*TranscriptSendToSessionModal[^}]*\}\s+from\s+['"]\.\/TranscriptSendToSessionModal['"]/);
        expect(sendToModalSource).toMatch(/import\(['"]\.\/TranscriptSendToSessionModal['"]\)/);

        const pluginPageContentPath = path.resolve(
            process.cwd(),
            'sources/components/plugins/pages/PluginPageContent.tsx',
        );
        const pluginPageContentSource = fs.readFileSync(pluginPageContentPath, 'utf8');
        expect(pluginPageContentSource).not.toMatch(/import\s+\{[^}]*PhoneMainTabLine[^}]*\}\s+from\s+['"]@\/components\/navigation\/shell\/PhoneMainTabLine['"]/);
        expect(pluginPageContentSource).toMatch(/import\(['"]@\/components\/navigation\/shell\/PhoneMainTabLine['"]\)/);
    });
});
