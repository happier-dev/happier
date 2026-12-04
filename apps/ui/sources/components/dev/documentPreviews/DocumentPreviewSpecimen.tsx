import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { renderSurface as renderDocxSurface } from '@happier-dev/plugins-document-previews/happier-plugin-ui/docx';
import { renderSurface as renderZipSurface } from '@happier-dev/plugins-document-previews/happier-plugin-ui/zip';

import { BundledPluginSurfaceMount, createBundledPluginFixtureHostApi } from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';
import { createPluginSurfaceContext, usePluginSurfaceEnvironment } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';

const PLUGIN_ID = 'happier.document-previews';

/** A six-file release archive (stored entries), so the tree has folders, nesting and a selected file. */
const RELEASE_ARCHIVE_BASE64 = 'UEsDBBQAAAAAANKWgl25Nbm1SQAAAEkAAAAVAAAAcmVsZWFzZS0wLjMvUkVBRE1FLm1kIyBSZWxlYXNlIDAuMwoKTm90ZXMsIGZpeHR1cmVzIGFuZCB0aGUgbWlncmF0aW9uIGd1aWRlIGZvciB0aGUgMC4zIGxpbmUuClBLAwQUAAAAAADSloJdH2U3jEMAAABDAAAAGAAAAHJlbGVhc2UtMC4zL0NIQU5HRUxPRy5tZCMjIDAuMy4wCgotIFBvb2wgZmFpbG92ZXIKLSBQcm90ZWN0ZWQgUERGIHVubG9jawotIElubGluZSBNQ1AgYXBwcwpQSwMEFAAAAAAA0paCXR/lUJNDAAAAQwAAAB0AAAByZWxlYXNlLTAuMy9kb2NzL21pZ3JhdGlvbi5tZCMgTWlncmF0aW5nIGZyb20gMC4yCgpSdW4gdGhlIHNldHRpbmdzIG1pZ3JhdGlvbiBvbmNlIHBlciBBY2NvdW50LgpQSwMEFAAAAAAA0paCXcxJkvY+AAAAPgAAABkAAAByZWxlYXNlLTAuMy9kb2NzL3Bvb2xzLm1kIyBNdWx0aS1wcm92aWRlciBwb29scwoKT3JkZXJlZCBwcm92aWRlcnMgd2l0aCBtb2RlbCBtYXBwaW5nLgpQSwMEFAAAAAAA0paCXcdSkWA6AAAAOgAAACEAAAByZWxlYXNlLTAuMy9maXh0dXJlcy9zZXNzaW9uLmpzb257ImlkIjoic2Vzc18wMDQyIiwidGl0bGUiOiJSZXRyeSByZWNvbm5lY3Qgd2l0aCBiYWNrb2ZmIn0KUEsDBBQAAAAAANKWgl36ruCnJQAAACUAAAAeAAAAcmVsZWFzZS0wLjMvZml4dHVyZXMvdXNhZ2UuY3N2d2luZG93LHJlbWFpbmluZwo1LWhvdXIsNjIKV2Vla2x5LDQ4ClBLAQIUAxQAAAAAANKWgl25Nbm1SQAAAEkAAAAVAAAAAAAAAAAAAACAAQAAAAByZWxlYXNlLTAuMy9SRUFETUUubWRQSwECFAMUAAAAAADSloJdH2U3jEMAAABDAAAAGAAAAAAAAAAAAAAAgAF8AAAAcmVsZWFzZS0wLjMvQ0hBTkdFTE9HLm1kUEsBAhQDFAAAAAAA0paCXR/lUJNDAAAAQwAAAB0AAAAAAAAAAAAAAIAB9QAAAHJlbGVhc2UtMC4zL2RvY3MvbWlncmF0aW9uLm1kUEsBAhQDFAAAAAAA0paCXcxJkvY+AAAAPgAAABkAAAAAAAAAAAAAAIABcwEAAHJlbGVhc2UtMC4zL2RvY3MvcG9vbHMubWRQSwECFAMUAAAAAADSloJdx1KRYDoAAAA6AAAAIQAAAAAAAAAAAAAAgAHoAQAAcmVsZWFzZS0wLjMvZml4dHVyZXMvc2Vzc2lvbi5qc29uUEsBAhQDFAAAAAAA0paCXfqu4KclAAAAJQAAAB4AAAAAAAAAAAAAAIABYQIAAHJlbGVhc2UtMC4zL2ZpeHR1cmVzL3VzYWdlLmNzdlBLBQYAAAAABgAGALYBAADCAgAAAAA=';

type Frame = 'tooLarge' | 'zip';

/**
 * Dev-only `/dev/document-preview`: the document-previews surfaces from source on fixture reads — a 48 MB
 * Word file past the preview limit, and a release archive's contents. Every other host read is refused.
 */
export function DocumentPreviewSpecimen(props: Readonly<{ frame: Frame }>) {
    const environment = usePluginSurfaceEnvironment(resolveLocalServicePreviewPlatform());
    const context = React.useMemo(() => createPluginSurfaceContext({
        mount: { kind: 'embedded', role: 'section', presentation: 'content' },
        target: { kind: 'app' },
        accountScope: { serverId: 'home', accountId: 'dev' },
        accountEncryptionMode: 'plain',
        environment,
        translations: {},
        targetedContributions: {
            target: { pluginId: PLUGIN_ID, occurrenceId: 'dev-document-preview', sourceCustody: { kind: 'development', registeredRootId: 'dev-document-preview' } },
            points: [],
        },
    } as Parameters<typeof createPluginSurfaceContext>[0]) as SurfaceContext, [environment]);
    const hostApi = React.useMemo<PluginUiHostApi>(() => {
        const base = createBundledPluginFixtureHostApi(context, {}, 'document preview');
        const tooLarge = props.frame === 'tooLarge';
        return {
            ...base,
            statOpenableContent: (async () => tooLarge
                ? { status: 'tooLarge', sizeBytes: 48_300_000 }
                : { status: 'ready', mimeType: 'application/zip', contentClass: 'binary', extension: 'zip', sizeBytes: 1_166, revision: 'r1' }) as unknown as PluginUiHostApi['statOpenableContent'],
            readOpenableContent: (async () => ({ status: 'ready', revision: 'r1', content: { kind: 'base64', base64: RELEASE_ARCHIVE_BASE64 } })) as unknown as PluginUiHostApi['readOpenableContent'],
        };
    }, [context, props.frame]);
    const module = React.useMemo(() => ({ renderSurface: props.frame === 'tooLarge' ? renderDocxSurface : renderZipSurface }), [props.frame]);
    return (
        <View style={styles.page} testID={`document-preview-specimen-${props.frame}`}>
            <BundledPluginSurfaceMount
                module={module as never}
                pluginId={PLUGIN_ID}
                displayName="Document previews"
                context={context}
                hostApi={hostApi}
                launchInput={{ kind: 'workspaceFile', handle: props.frame === 'tooLarge' ? 'quarterly-report.docx' : 'release-0.3.zip' } as never}
            />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
}));
