import * as React from 'react';
import { Image, Platform, Pressable, View } from 'react-native';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';

import { SafeNativeSvgXml } from '@/components/ui/media/SafeNativeSvgXml';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { decodeBase64 } from '@/encryption/base64';
import { SessionPaneLazyLoader } from '@/components/sessions/panes/SessionPaneLazyLoader';
import { Modal } from '@/modal';

const loadFileVideoPreview = async () => (await import('@/components/sessions/files/content/FileVideoPreview')).FileVideoPreview;

type FileStateProps = {
    theme: any;
};

function getBasename(path: string): string {
    const parts = path.split('/');
    const last = parts.at(-1) ?? path;
    return last || path;
}

export function FileLoadingState({ theme, filePath }: FileStateProps & { filePath: string }) {
    const fileName = getBasename(filePath);
    return (
        <View
            style={{
                flex: 1,
                backgroundColor: theme.colors.surface.base,
                justifyContent: 'center',
                alignItems: 'center',
            }}
        >
            <ActivitySpinner size="small" color={theme.colors.text.secondary} />
            <Text
                style={{
                    marginTop: 16,
                    fontSize: 16,
                    color: theme.colors.text.secondary,
                    ...Typography.default(),
                }}
            >
                {t('files.loadingFile', { fileName })}
            </Text>
        </View>
    );
}

export function FileErrorState({ theme, filePath, error, onRetry }: FileStateProps & { filePath: string; error: string; onRetry: () => void }) {
    return (
        <View
            style={{
                flex: 1,
                backgroundColor: theme.colors.surface.base,
                justifyContent: 'center',
                alignItems: 'center',
                padding: 20,
            }}
        >
            <Text
                style={{
                    fontSize: 18,
                    color: theme.colors.state.danger.foreground,
                    marginBottom: 8,
                    ...Typography.default('semiBold'),
                }}
            >
                {t('common.error')}
            </Text>
            <Text
                style={{
                    fontSize: 16,
                    color: theme.colors.text.secondary,
                    textAlign: 'center',
                    ...Typography.default(),
                }}
            >
                {error}
            </Text>
            <Text
                style={{
                    fontSize: 14,
                    color: theme.colors.text.secondary,
                    textAlign: 'center',
                    marginTop: 8,
                    ...Typography.default(),
                }}
            >
                {filePath}
            </Text>
            <Pressable
                accessibilityRole="button"
                onPress={onRetry}
                style={{
                    marginTop: 16,
                    paddingHorizontal: 14,
                    paddingVertical: 10,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.colors.border.default,
                    backgroundColor: theme.colors.surface.inset ?? theme.colors.surface.base,
                }}
            >
                <Text style={{ fontSize: 14, color: theme.colors.text.primary, ...Typography.default('semiBold') }}>
                    {t('common.retry')}
                </Text>
            </Pressable>
        </View>
    );
}

function FileRasterPreview({ uri, fileName, fallback, wrap }: Readonly<{
    uri: string;
    fileName: string;
    fallback: React.ReactElement;
    wrap: (preview: React.ReactElement, loading?: boolean) => React.ReactElement;
}>) {
    const [status, setStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading');
    const onLoad = React.useCallback(() => setStatus('loaded'), []);
    const onError = React.useCallback(() => setStatus('error'), []);

    if (status === 'error') return fallback;
    return wrap(
        <Image
            source={{ uri }}
            resizeMode="contain"
            style={{ width: '100%', height: '100%' }}
            accessibilityLabel={fileName}
            onLoad={onLoad}
            onError={onError}
        />,
        status === 'loading',
    );
}

export function FileBinaryState({ theme, filePath, imagePreviewUri, imagePreviewSvgXml, imagePreviewLoading = false, sessionId, videoMimeType, videoPreviewRevision, isActive = true }: FileStateProps & {
    filePath: string;
    imagePreviewUri?: string | null;
    imagePreviewSvgXml?: string | null;
    imagePreviewLoading?: boolean;
    sessionId?: string;
    videoMimeType?: string | null;
    videoPreviewRevision?: string | null;
    isActive?: boolean;
}) {
    const svgXml = React.useMemo(() => {
        if (typeof imagePreviewSvgXml === 'string' && imagePreviewSvgXml.trim().length > 0) {
            return imagePreviewSvgXml;
        }
        if (Platform.OS === 'web') return null;
        if (typeof imagePreviewUri !== 'string') return null;
        if (!imagePreviewUri.startsWith('data:image/svg+xml')) return null;
        const base64Index = imagePreviewUri.indexOf('base64,');
        if (base64Index < 0) return null;
        const base64 = imagePreviewUri.slice(base64Index + 'base64,'.length);
        if (!base64) return null;
        try {
            const bytes = decodeBase64(base64, 'base64');
            const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
            return decoded.includes('<svg') ? decoded : null;
        } catch {
            return null;
        }
    }, [imagePreviewSvgXml, imagePreviewUri]);
    const hasVideoPreview = Boolean(sessionId && videoMimeType);
    const loading = (
        <ActivitySpinner testID="file-image-preview-loading" size="small" color={theme.colors.text.secondary} />
    );
    const wrapPreview = (preview: React.ReactElement, decoding = false) => (
        <Pressable
            testID="file-image-preview"
            accessibilityRole="imagebutton"
            accessibilityLabel={`${t('common.open')}: ${filePath}`}
            aria-busy={decoding}
            disabled={!sessionId}
            onPress={async () => {
                if (!sessionId) return;
                const { AttachmentImagePreviewModal } = await import('@/components/sessions/attachments/preview/AttachmentImagePreviewModal');
                Modal.show({
                    component: AttachmentImagePreviewModal,
                    props: { images: [{ kind: 'session-image', sessionId, filePath, title: getBasename(filePath) }] },
                });
            }}
            style={{
                width: '100%',
                maxWidth: 720,
                height: 320,
                borderRadius: 12,
                overflow: 'hidden',
                borderWidth: 1,
                borderColor: theme.colors.border.default,
                backgroundColor: theme.colors.surface.inset ?? theme.colors.surface.base,
                marginBottom: 14,
            }}
        >
            {preview}
            {decoding ? (
                <View pointerEvents="none" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}>
                    {loading}
                </View>
            ) : null}
        </Pressable>
    );
    const fallback = (
        <>
            <Text
                style={{
                    fontSize: 18,
                    color: theme.colors.text.secondary,
                    marginBottom: 8,
                    ...Typography.default('semiBold'),
                }}
            >
                {hasVideoPreview ? t('files.videoPreview') : t('files.binaryFile')}
            </Text>
            {!hasVideoPreview ? (
                <Text
                    style={{
                        fontSize: 16,
                        color: theme.colors.text.secondary,
                        textAlign: 'center',
                        ...Typography.default(),
                    }}
                >
                    {t('files.cannotDisplayBinary')}
                </Text>
            ) : null}
        </>
    );

    let imageContent = fallback;
    if (imagePreviewLoading) {
        imageContent = loading;
    } else if (svgXml) {
        imageContent = <SafeNativeSvgXml xml={svgXml} width="100%" height="100%" fallback={fallback} wrap={wrapPreview} />;
    } else if (imagePreviewUri?.trim()) {
        imageContent = (
            <FileRasterPreview
                key={imagePreviewUri}
                uri={imagePreviewUri}
                fileName={getBasename(filePath)}
                fallback={fallback}
                wrap={wrapPreview}
            />
        );
    }

    return (
        <View
            style={{
                flex: 1,
                backgroundColor: theme.colors.surface.base,
                justifyContent: 'center',
                alignItems: 'center',
                padding: 20,
            }}
        >
            {sessionId && videoMimeType ? (
                <SessionPaneLazyLoader
                    key={JSON.stringify([sessionId, filePath, videoPreviewRevision])}
                    testID="file-video-module-loading"
                    load={loadFileVideoPreview}
                    props={{ sessionId, filePath, mimeType: videoMimeType, revision: videoPreviewRevision, isActive }}
                />
            ) : null}
            {imageContent}
            <Text
                style={{
                    fontSize: 14,
                    color: theme.colors.text.secondary,
                    textAlign: 'center',
                    marginTop: 8,
                    ...Typography.default(),
                }}
            >
                {filePath}
            </Text>
        </View>
    );
}
