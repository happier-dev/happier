import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { OfficeFirstPageFormat } from '@happier-dev/plugins-document-previews/first-page';

import { PluginPassiveDocumentFrame } from '@/components/plugins/surfaces/PluginPassiveDocumentFrame';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { useDeviceType } from '@/utils/platform/responsive';

export type OfficeFile = Readonly<{ name: string; format: OfficeFirstPageFormat;
    /** What is here already, or the read that brings it once the picture is shown. */
    bytes: Uint8Array | (() => Promise<Uint8Array>) }>;

/** The page is laid out this wide (a sheet fills it) and drawn small, so its rows keep their shape. */
const PAGE_WIDTH_PX = 560;
const BORDER_PX = 1;
const PICTURE = { wide: { width: 150, height: 100 }, phone: { width: 132, height: 88 } } as const;

/** The file itself, small: its first page. No viewer opens for it. */
export function OfficeFilePicture({ file, size }: Readonly<{ file: OfficeFile; size?: Readonly<{ width: number; height: number }> }>) {
    const phone = useDeviceType() === 'phone';
    const box = size ?? (phone ? PICTURE.phone : PICTURE.wide);
    const [page, setPage] = React.useState<ArtifactHtmlBundleV1 | null>(null);
    React.useEffect(() => {
        const reading = new AbortController();
        void import('@happier-dev/plugins-document-previews/first-page')
            .then(async ({ readOfficeFirstPage }) => readOfficeFirstPage(
                typeof file.bytes === 'function' ? await file.bytes() : file.bytes, file.format, reading.signal))
            .then(first => { if (!reading.signal.aborted) setPage(first); }, () => {});
        return () => reading.abort();
    }, [file.bytes, file.format]);
    const scale = (box.width - 2 * BORDER_PX) / PAGE_WIDTH_PX;
    return (
        <View testID="office-file-picture" accessibilityRole="image" accessibilityLabel={file.name} style={[styles.box, box]}>
            {page ? (
                <View aria-hidden style={[styles.page, { width: PAGE_WIDTH_PX, height: box.height / scale, transform: [{ scale }] }]}>
                    <PluginPassiveDocumentFrame title={file.name} bundle={page} testID="office-file-picture-page" />
                </View>
            ) : <FileIcon fileName={file.name} size={32} appearance="line" />}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    box: {
        flexShrink: 0,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        borderRadius: theme.borderRadius.md,
        borderWidth: BORDER_PX,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    page: {
        position: 'absolute',
        top: 0,
        left: 0,
        transformOrigin: 'top left',
        pointerEvents: 'none',
    },
}));
