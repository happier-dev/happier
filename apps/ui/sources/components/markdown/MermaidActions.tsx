import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconAction } from '@/components/ui/buttons/IconAction';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { useTemporaryCopyFeedback } from '@/components/ui/copy/useTemporaryCopyFeedback';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import { t } from '@/text';
import { setClipboardStringSafe } from '@/utils/ui/clipboard';

import { MermaidViewerModal, type MermaidViewerDiagram } from './MermaidViewerModal';

export function MermaidActions({ content, getDiagram }: Readonly<{
    content: string;
    getDiagram?: () => MermaidViewerDiagram;
}>) {
    const { theme } = useUnistyles();
    const webPortalTarget = useModalPortalTarget();
    const { isCopied, markCopied } = useTemporaryCopyFeedback();

    const copyMermaid = React.useCallback(async () => {
        if (await setClipboardStringSafe(content)) {
            markCopied();
            return;
        }
        Modal.alert(t('common.error'), t('markdown.copyFailed'), [{ text: t('common.ok'), style: 'cancel' }]);
    }, [content, markCopied]);

    return (
        <View style={styles.actions}>
            {getDiagram ? (
                <IconAction
                    testID="mermaid-expand-button"
                    accessibilityLabel={t('markdown.mermaidViewer.open')}
                    hitSlop={5}
                    onPress={(event) => {
                        event?.stopPropagation?.();
                        Modal.show({
                            component: MermaidViewerModal,
                            props: { diagram: getDiagram() },
                            chrome: {
                                kind: 'card',
                                title: t('markdown.mermaidViewer.title'),
                                layout: 'fill',
                                testID: 'mermaid-viewer',
                                closeButtonTestID: 'mermaid-viewer-close',
                                dimensions: { size: 'lg', width: Number.POSITIVE_INFINITY, maxHeightRatio: 1, viewportMargin: { horizontal: 8 } },
                            },
                            ...(webPortalTarget ? { webPortalTarget } : {}),
                        });
                    }}
                >
                    <Icon name="arrows-out" size={16} color={theme.colors.text.secondary} />
                </IconAction>
            ) : null}
            <Pressable
                testID="mermaid-copy-button"
                accessibilityRole="button"
                accessibilityLabel={t('common.copy')}
                style={styles.copy}
                onPress={copyMermaid}
            >
                {isCopied() ? <CopiedPill visible testID="mermaid-copy-feedback" /> : <Text style={styles.copyLabel}>{t('common.copy')}</Text>}
            </Pressable>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    actions: {
        position: 'absolute',
        top: 8,
        right: 8,
        zIndex: 10,
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: 8,
        backgroundColor: theme.colors.surface.inset,
    },
    copy: {
        minHeight: 34,
        justifyContent: 'center',
        paddingHorizontal: 10,
    },
    copyLabel: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
}));
