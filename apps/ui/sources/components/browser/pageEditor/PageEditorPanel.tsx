import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useSessionCockpitBottomChromeHeight } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { useBottomFooterReport } from '@/modal/components/card/bottomFooterExtent';
import { shadowLevelStyle } from '@/shadowElevation';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { PageChangeList } from './PageChangeList';
import { pageChangeLines } from './pageChangeLines';
import { PageCodePanel } from './PageCodePanel';
import type { PageEditorScreen, PageEditorTab } from './pageEditorScreen';
import { PagePartPanel } from './PagePartPanel';
import { PageStartPanel } from './PageStartPanel';

export const PAGE_EDITOR_PANEL_WIDTH_PX = 300;

/** Where the person says what is counted: beside the page on a computer, below it on a phone, there as a sheet once there is something to say. */
export function PageCountFrame({ phone, sheet, children }: Readonly<{ phone: boolean; sheet: boolean; children: React.ReactNode }>) {
    // On a phone a notice stands above what is chosen here, over the page.
    const chromeBelow = Math.max(useChromeSafeAreaInsets().bottom, useSessionCockpitBottomChromeHeight());
    const reportBelow = useBottomFooterReport(phone ? chromeBelow : null);
    return <View testID="page-editor.panel" onLayout={phone ? reportBelow : undefined} style={!phone ? styles.panel : sheet ? styles.belowSheet : styles.below}>{children}</View>;
}

/** Beside the page on a computer, a sheet over it on a phone: the pressed part, every change, and the code. */
export const PageEditorPanel = React.memo(function PageEditorPanel({ screen, phone, serverId }: Readonly<{
    screen: PageEditorScreen;
    /** The Home whose people wrote the draft. */
    serverId?: string;
    phone: boolean;
}>) {
    const { editor, tab } = screen;
    const { entries } = editor.draft;
    const count = React.useMemo(() => pageChangeLines(entries).length, [entries]);
    const tabs = React.useMemo(() => ([
        { id: 'change' as PageEditorTab, label: t('pageEditor.tabChange') },
        { id: 'changes' as PageEditorTab, label: t('pageEditor.tabChanges'), ...(count > 0 ? { count: String(count) } : {}) },
        { id: 'code' as PageEditorTab, label: t('pageEditor.tabCode') },
    ]), [count]);
    if (phone && !screen.open) return null;
    return (
        <View testID="page-editor.panel" style={phone ? styles.sheet : styles.panel}>
            <View style={[styles.head, phone ? styles.sheetHead : null]}>
                <View style={styles.tabs}><SegmentedTabBar testIDPrefix="page-editor.tab" presentation="plain" plainDensity="lined" tabs={tabs} activeTabId={tab} onSelectTab={screen.showTab} /></View>
                {phone ? <View style={styles.sheetDown}><IconButton testID="page-editor.sheet" variant="plain" iconName="caret-down" accessibilityLabel={t('pageEditor.sheetDown')} onPress={() => screen.setOpen(false)} /></View> : null}
            </View>
            <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
                {tab === 'code' ? <PageCodePanel screen={screen} />
                    : tab === 'changes' ? (entries.length > 0 ? <PageChangeList editor={editor} serverId={serverId} /> : <PanelNote title={t('pageEditor.changesEmpty')} body={t('pageEditor.changesEmptyBody')} />)
                    : editor.selectedPart && !screen.placing ? <PagePartPanel key={JSON.stringify(editor.selectedPart.target)} screen={screen} part={editor.selectedPart} />
                    : <PageStartPanel screen={screen} />}
            </ScrollView>
        </View>
    );
});

/** The empty panel says the one thing to do next. */
export function PanelNote({ icon, title, body, code, children }: React.PropsWithChildren<Readonly<{ icon?: React.ComponentProps<typeof Icon>['name']; title: string; body: string;
    /** A name in the body as the code writes it. */
    code?: string }>>) {
    const { theme } = useUnistyles();
    const at = code ? body.indexOf(code) : -1;
    return (
        <View style={styles.note}>
            {icon ? <View style={styles.mark}><View style={[StyleSheet.absoluteFill, styles.markTint]} /><Icon name={icon} size={26} color={theme.colors.accent.blue} /></View> : null}
            <Text variant="label" emphasis="semiBold" style={styles.title}>{title}</Text>
            <Text variant="body" style={styles.body}>{code && at >= 0 ? <>{body.slice(0, at)}<Text variant="meta" style={styles.code}>{code}</Text>{body.slice(at + code.length)}</> : body}</Text>
            {children}
        </View>
    );
}

/** One group of a panel, with a line above it. */
export function PanelSection({ title, trailing, first = false, children }: React.PropsWithChildren<Readonly<{ title?: string; first?: boolean; trailing?: React.ReactNode }>>) {
    return (
        <View style={[styles.section, first ? styles.sectionFirst : null]}>
            {title ? <View style={styles.sectionHead}><Text variant="body" emphasis="semiBold" style={styles.sectionTitle} accessibilityRole="header">{title}</Text>{trailing}</View> : null}
            {children}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    panel: { width: PAGE_EDITOR_PANEL_WIDTH_PX, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '56%', borderTopLeftRadius: theme.borderRadius.xxl, borderTopRightRadius: theme.borderRadius.xxl, backgroundColor: theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[4]) },
    // Pointing on a phone keeps the page above it.
    below: { flexShrink: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base },
    // It lies over the page's last strip, so the page shows behind its round corners.
    belowSheet: { height: '66%', flexShrink: 0, backgroundColor: theme.colors.surface.base, marginTop: -theme.borderRadius.xxl, borderTopLeftRadius: theme.borderRadius.xxl, borderTopRightRadius: theme.borderRadius.xxl, ...shadowLevelStyle(theme.colors.shadowLevels[4]) },
    head: { height: 43, flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: theme.space.s16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
    sheetHead: { height: 48 },
    sheetDown: { alignSelf: 'center' },
    tabs: { flex: 1, minWidth: 0 },
    scroll: { flex: 1 },
    note: { alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s24, paddingTop: 30, paddingBottom: 26 },
    mark: { width: 48, height: 48, borderRadius: 14, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', marginBottom: theme.space.s6 },
    markTint: { opacity: 0.13, backgroundColor: theme.colors.accent.blue },
    title: { color: theme.colors.text.primary, textAlign: 'center' },
    body: { color: theme.colors.text.secondary, textAlign: 'center' },
    code: { ...Typography.mono(), color: theme.colors.text.secondary },
    section: { gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s14, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    sectionFirst: { borderTopWidth: 0, paddingTop: theme.space.s16 },
    sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    sectionTitle: { color: theme.colors.text.primary },
}));
