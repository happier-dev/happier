import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { shadowLevelStyle } from '@/shadowElevation';
import type { PageEditor, PageEditorBlockedCode, PageEditorPolicyBlock } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

import { operationWords } from './PageEventPanel';
import type { PageEditorPending } from './usePageEditorHost';

const NOT_READY = {
    connectedChrome: { title: 'pageEditor.chromeTitle', body: 'pageEditor.chromeBody' },
    noEnvironment: { title: 'pageEditor.strangeTitle', body: 'pageEditor.strangeBody' },
    unsupportedTarget: { title: 'pageEditor.unsupportedTitle', body: 'pageEditor.unsupportedBody' },
    unavailable: { title: 'pageEditor.unclearTitle', body: 'pageEditor.unclearBody' },
} as const;

/** The page can't be changed in this Browser: why, and the one press that helps. */
export const PageEditorNotReady = React.memo(function PageEditorNotReady({ kind, openManaged, onClose }: Readonly<{
    kind: PageEditorPending['kind'];
    openManaged: PageEditor['openManaged'];
    onClose: () => void;
}>) {
    const [busy, setBusy] = React.useState(false);
    const [failed, setFailed] = React.useState<string | null>(null);
    const { theme } = useUnistyles();
    const chrome = kind === 'connectedChrome';
    const open = async () => {
        setBusy(true);
        try { const result = await openManaged(); setFailed(result.kind === 'ok' ? null : operationWords(result)); } finally { setBusy(false); }
    };
    if (kind === 'opening') {
        return (
            <View style={styles.opening} pointerEvents="none">
                <View testID="page-editor.opening" style={[styles.pill, { backgroundColor: theme.colors.edge.cardFill }]} accessibilityLiveRegion="polite">
                    <ActivitySpinner size="small" color={theme.colors.text.secondary} />
                    <Text variant="body" emphasis="medium" style={styles.title}>{t('pageEditor.gettingReady')}</Text>
                </View>
            </View>
        );
    }
    const words = NOT_READY[kind];
    return (
        <Over testID={`page-editor.${kind}`} title={t(words.title)} body={failed ?? t(words.body)}
            actions={<>
                <RoundButton testID="page-editor.not-ready.close" size="normal" display="ghost" title={t('common.close')} onPress={onClose} />
                {chrome ? <RoundButton testID="page-editor.open-managed" size="normal" title={t('pageEditor.openManaged')} loading={busy} onPress={() => void open()} /> : null}
            </>} />
    );
});

const NOT_SHOWN = {
    versionScript: { title: 'pageEditor.notShownTitle', wish: 'pageEditor.inAppWish', takeOut: 'pageEditor.takeScriptsOut' },
    versionStyle: { title: 'pageEditor.stylesNotShown', wish: 'pageEditor.stylesInAppWish', takeOut: 'pageEditor.takeStylesOut' },
    versionCode: { title: 'pageEditor.bothNotShown', wish: 'pageEditor.bothInAppWish', takeOut: 'pageEditor.takeBothOut' },
} as const satisfies Record<PageEditorBlockedCode, unknown>;

/** The website's own rule keeps our script out. The change is an agent's work in the app's code. */
export const PageEditorPolicy = React.memo(function PageEditorPolicy({ block, onAsk, onTakeOut, onClose }: Readonly<{
    block: PageEditorPolicyBlock;
    /** Without these the person only looks at the page: nothing is changed from here. */
    onAsk?: (wish: string) => void;
    onTakeOut?: () => void;
    onClose: () => void;
}>) {
    if (block.what !== 'loader') {
        const words = NOT_SHOWN[block.what];
        return (
            <Over testID="page-editor.scripts-refused" title={t(words.title)} body={t('pageEditor.notShownBody')} actions={<>
                {onAsk ? <RoundButton testID="page-editor.policy.in-app" size="normal" display="secondary" title={t('pageEditor.inApp')} onPress={() => onAsk(t(words.wish))} />
                    : <RoundButton testID="page-editor.policy.close" size="normal" display="ghost" title={t('common.close')} onPress={onClose} />}
                {onTakeOut ? <RoundButton testID="page-editor.policy.take-out" size="normal" title={t(words.takeOut)} onPress={onTakeOut} /> : null}
            </>} />
        );
    }
    return (
        <Over testID="page-editor.policy" title={t('pageEditor.policyTitle')} body={t('pageEditor.policyBody')} actions={<>
            <RoundButton testID="page-editor.policy.close" size="normal" display="ghost" title={t('common.close')} onPress={onClose} />
            {onAsk ? <RoundButton testID="page-editor.policy.add" size="normal" title={t('pageEditor.addAddress')} onPress={() => onAsk(t('pageEditor.addAddressWish', { directive: block.directive, address: originOf(block.url) }))} /> : null}
        </>}>
            <View style={styles.rules}>
                <Rule label={t('pageEditor.ruleNow')} rule={block.rule ?? block.directive} />
                <Rule label={t('pageEditor.ruleNew')} rule={`${block.rule ?? block.directive} ${originOf(block.url)}`} strong />
            </View>
        </Over>
    );
});

function originOf(url: string): string {
    try { return new URL(url).origin; } catch { return url; }
}

function Rule({ label, rule, strong }: Readonly<{ label: string; rule: string; strong?: boolean }>) {
    return (
        <View style={styles.rule}>
            <Text variant="meta" style={styles.words}>{label}</Text>
            <Text variant="meta" style={[styles.code, strong ? styles.title : null]}>{rule}</Text>
        </View>
    );
}

/** Stands over the page, which stays in sight behind it. */
function Over({ testID, title, body, actions, children }: React.PropsWithChildren<Readonly<{ testID: string; title: string; body: string; actions: React.ReactNode }>>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.over}>
            <View testID={testID} style={[styles.card, { backgroundColor: theme.colors.edge.cardFill }]} accessibilityLiveRegion="polite">
                <Text variant="heading" emphasis="semiBold" style={styles.title} accessibilityRole="header">{title}</Text>
                <Text variant="body" style={styles.words}>{body}</Text>
                {children}
                <View style={styles.actions}>{actions}</View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    over: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: theme.space.s16, backgroundColor: theme.colors.overlay.scrim },
    opening: { ...StyleSheet.absoluteFillObject, alignItems: 'center', padding: theme.space.s16 },
    pill: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.border.default, ...shadowLevelStyle(theme.colors.shadowLevels[3]) },
    card: { width: '100%', maxWidth: 440, gap: theme.space.s8, padding: theme.space.s24, borderRadius: theme.borderRadius.xxl, borderWidth: 1, borderColor: theme.colors.border.default, ...shadowLevelStyle(theme.colors.shadowLevels[4]) },
    title: { color: theme.colors.text.primary },
    words: { color: theme.colors.text.secondary },
    code: { ...Typography.mono(), color: theme.colors.text.secondary },
    rules: { gap: theme.space.s10, marginTop: theme.space.s8, padding: theme.space.s12, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    rule: { gap: theme.space.s2 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: theme.space.s8, marginTop: theme.space.s12 },
}));
