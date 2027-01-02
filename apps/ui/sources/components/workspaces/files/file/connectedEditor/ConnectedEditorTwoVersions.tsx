import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/** Two readable pages beside each other need this much; below it one stands above the other. */
const BESIDE_MIN_WIDTH_PX = 640;

/** A save that was refused: the person's whole file beside the newest one, each with its own answer. */
export function ConnectedEditorTwoVersions(props: Readonly<{
    /** Somebody else saved first; otherwise the save itself was refused. */
    changed: boolean;
    /** The editor went away with it, instead of the person closing it. */
    stopped?: boolean;
    /** Each file in its ordinary viewer. */
    yours: React.ReactNode;
    newest: React.ReactNode;
    onSaveCopy: () => Promise<void>;
    onUseNewest: () => Promise<void>;
}>) {
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState<number | null>(null);
    const [busy, setBusy] = React.useState<'copy' | 'newest' | null>(null);
    const run = (which: 'copy' | 'newest', work: () => Promise<void>) => () => { setBusy(which); void work().finally(() => setBusy(null)); };
    const beside = width !== null && width >= BESIDE_MIN_WIDTH_PX;
    const what = props.stopped ? t('files.pane.page.connectedEditorStopped')
        : t(props.changed ? 'files.pane.page.connectedEditorChanged' : 'files.pane.page.connectedEditorRefused');
    const file = (which: 'yours' | 'newest', from: string | null, answer: React.ReactNode, view: React.ReactNode) => (
        <View testID={`connected-editor-${which}`} style={[styles.file, which === 'newest' && (beside ? styles.right : styles.under), { borderColor: theme.colors.border.default }]}>
            <View style={styles.bar}>
                <View style={styles.name}>
                    <Text style={styles.title} numberOfLines={1}>{t(which === 'yours' ? 'files.pane.page.connectedEditorYours' : 'files.pane.page.connectedEditorNewest')}</Text>
                    {from ? <Text style={styles.from} numberOfLines={1}>{from}</Text> : null}
                </View>
                {answer}
            </View>
            <View style={styles.page}>{view}</View>
        </View>
    );
    return (
        <FloatingChromeClearedFrame testID="connected-editor-two-versions" style={styles.root} onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
            <SurfaceFreshnessLine testID="connected-editor-not-saved" tone="warning" emphasis={what}
                reason={[what, props.stopped ? t('files.pane.page.connectedEditorStoppedRefused') : '', t('files.pane.page.connectedEditorNotSaved')].filter(Boolean).join(' ')} />
            <View style={[styles.files, beside && styles.beside]}>
                {file('yours', t('files.pane.page.connectedEditorFrom'),
                    <ToolbarButton testID="connected-editor-save-copy" tone="primary" label={t('files.pane.page.connectedEditorSaveCopy')} busy={busy === 'copy'} disabled={busy !== null} onPress={run('copy', props.onSaveCopy)} />, props.yours)}
                {file('newest', null,
                    <ToolbarButton testID="connected-editor-use-newest" label={t('files.pane.page.connectedEditorUseNewest')} busy={busy === 'newest'} disabled={busy !== null} onPress={run('newest', props.onUseNewest)} />, props.newest)}
            </View>
        </FloatingChromeClearedFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0, minWidth: 0, alignSelf: 'stretch' },
    files: { flex: 1, minHeight: 0 },
    beside: { flexDirection: 'row' },
    file: { flex: 1, minHeight: 0, minWidth: 0 },
    right: { borderLeftWidth: 1 },
    under: { borderTopWidth: 1 },
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        minHeight: 52,
        paddingHorizontal: theme.space.s16,
    },
    name: { flex: 1, minWidth: 0 },
    title: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    from: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    // A viewer still loading can be taller than half the page: it never lies over the other file's buttons.
    page: { flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' },
}));
