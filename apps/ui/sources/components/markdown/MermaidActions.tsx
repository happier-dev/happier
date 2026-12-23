import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { Text } from '@/components/ui/text/Text';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal } from '@/modal';
import { useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import { t } from '@/text';

import { MermaidViewerModal, type MermaidViewerDiagram } from './MermaidViewerModal';

export function MermaidActions({ content, getDiagram }: Readonly<{
    content: string;
    getDiagram?: () => MermaidViewerDiagram;
}>) {
    const webPortalTarget = useModalPortalTarget();
    const copyFeedback = useHappierCopyFeedback();
    const writeClipboard = useClipboardWrite();

    const copyMermaid = React.useCallback(async () => {
        if (await writeClipboard(content)) {
            copyFeedback.markCopied('mermaid');
            return;
        }
        Modal.alert(t('common.error'), t('markdown.copyFailed'), [{ text: t('common.ok'), style: 'cancel' }]);
    }, [content, copyFeedback, writeClipboard]);

    return (
        <View style={styles.actions}>
            {getDiagram ? (
                <IconButton
                    testID="mermaid-expand-button"
                    iconName="arrows-out"
                    hasPopup="dialog"
                    accessibilityLabel={t('markdown.mermaidViewer.open')}
                    tooltip={t('markdown.mermaidViewer.open')}
                    onPress={(event) => {
                        event?.stopPropagation?.();
                        Modal.show({
                            component: MermaidViewerModal,
                            props: { diagram: getDiagram() },
                            chrome: { kind: 'stage', title: t('markdown.mermaidViewer.title'), testID: 'mermaid-viewer' },
                            ...(webPortalTarget ? { webPortalTarget } : {}),
                        });
                    }}
                />
            ) : null}
            <Pressable
                testID="mermaid-copy-button"
                accessibilityRole="button"
                accessibilityLabel={t('common.copy')}
                style={styles.copy}
                onPress={copyMermaid}
            >
                {copyFeedback.isCopied('mermaid') ? (
                    <CopiedPill visible testID="mermaid-copy-feedback" />
                ) : (
                    <Text variant="meta" emphasis="semiBold" style={styles.copyLabel}>{t('common.copy')}</Text>
                )}
            </Pressable>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    actions: {
        position: 'absolute',
        top: theme.space.s8,
        right: theme.space.s8,
        zIndex: 10,
        flexDirection: 'row',
        alignItems: 'center',
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.inset,
    },
    copy: {
        justifyContent: 'center',
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
    },
    copyLabel: {
        color: theme.colors.text.primary,
    },
}));
