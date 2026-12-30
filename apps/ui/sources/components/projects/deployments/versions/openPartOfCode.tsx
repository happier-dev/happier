import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { PageChangeList } from '@/components/browser/pageEditor/PageChangeList';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { PageEditorEntry } from '@/sync/domains/browser/pageEdits/types';
import { t } from '@/text';

type Input = Readonly<{
    entries: readonly PageEditorEntry[];
    /** Hands the changes to an agent, which writes them into the code. */
    onStart: () => Promise<void>;
}>;

/** What an agent would write into the code. Until that is online the page stays as it is. */
export function openPartOfCode(input: Input): void {
    Modal.show({
        component: PartOfCodeSheet, props: input, closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'part-of-code',
            title: t('visitorVersions.makePartOfCode'), subtitle: t('visitorVersions.partOfCodeSub') },
    });
}

/** The whole wish: what to do in words, and every change exactly as the page has it. */
export function partOfCodeWish({ name, key, pageAddress, entries }: Readonly<{ name: string; key: string; pageAddress: string; entries: readonly PageEditorEntry[] }>): string {
    const facts = entries.map(({ device, partKind, payload }) => ({ part: partKind, screens: device, ...payload }));
    return `${t('visitorVersions.partOfCodePrompt', { name, key, path: new URL(pageAddress).pathname })}\n\n\`\`\`json\n${JSON.stringify(facts, null, 2)}\n\`\`\`\n`;
}

function PartOfCodeSheet({ entries, onStart, onClose, setChrome }: CustomModalInjectedProps & Input) {
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const [busy, setBusy] = React.useState(false);
    React.useEffect(() => {
        const start = async () => { setBusy(true); try { await onStart(); onClose(); } finally { setBusy(false); } };
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'part-of-code', title: t('visitorVersions.makePartOfCode'), subtitle: t('visitorVersions.partOfCodeSub'),
            footer: <ModalCardFooterActions phoneCancel note={t('visitorVersions.partOfCodeNote')} cancel={{ title: t('visitorVersions.leaveAsItIs'), onPress: onClose, disabled: busy, testID: 'part-of-code.cancel' }}>
                <RoundButton testID="part-of-code.go" title={t('visitorVersions.doIt')} loading={busy} onPress={() => void start()} />
            </ModalCardFooterActions> });
    }, [busy, onClose, onStart, setChrome]);
    return (
        <View style={[styles.root, { paddingHorizontal: gutter }]}>
            <PageChangeList entries={entries} />
            <View style={styles.note}><Icon name="code" size={16} color={theme.colors.text.secondary} /><Text variant="body" style={styles.words}>{t('visitorVersions.partOfCodeBody')}</Text></View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { paddingBottom: theme.space.s16, gap: theme.space.s14 },
    note: { flexDirection: 'row', gap: theme.space.s10 },
    words: { flex: 1, color: theme.colors.text.secondary },
}));
