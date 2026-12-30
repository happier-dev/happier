import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { CheckRow } from './CheckRow';
import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import type { FlagCodeLine } from './FlagAbout';
import { flagQuietDays } from './flagTidy';
import { servedChoice } from './servedChange';
import { VersionPicture } from './VersionPicture';
import { audienceWords, changeTitle } from './versionWords';

export type RemovableFlag = Readonly<{ change: DeploymentChangeView; version: DeploymentVersionView }>;
type Input = Readonly<{
    flags: readonly RemovableFlag[];
    nowMs: number;
    /** Null when no computer with the code can be reached. */
    loadLines: (keys: readonly string[]) => Promise<Readonly<Record<string, readonly FlagCodeLine[]>> | null>;
    /** Hands the chosen ones to an agent, which makes one change to look at. */
    onRemove: (keys: readonly string[]) => Promise<void> | void;
}>;

/** Shows which old code would go. Nothing leaves without this look. */
export function openFlagsRemoval(input: Input): void {
    Modal.show({
        component: FlagsRemovalSheet,
        props: input,
        closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'visitor-removal',
            title: t('visitorVersions.removalTitle'), subtitle: t('visitorVersions.removalBody') },
    });
}

function FlagsRemovalSheet({ flags, nowMs, loadLines, onRemove, setChrome, onClose }: Input & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const [left, setLeft] = React.useState<ReadonlySet<string>>(() => new Set());
    const [lines, setLines] = React.useState<Readonly<Record<string, readonly FlagCodeLine[]>> | null | 'loading'>('loading');
    const [busy, setBusy] = React.useState(false);
    React.useEffect(() => {
        let current = true;
        void loadLines(flags.map(({ change }) => change.key)).then((next) => { if (current) setLines(next); }, () => { if (current) setLines(null); });
        return () => { current = false; };
    }, [flags, loadLines]);
    const keys = flags.map(({ change }) => change.key).filter((key) => !left.has(key));
    const remove = async () => {
        setBusy(true);
        try { await onRemove(keys); onClose(); } finally { setBusy(false); }
    };
    const removeRef = React.useRef(remove);
    removeRef.current = remove;
    const none = keys.length === 0;
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', screenKey: 'removal', title: t('visitorVersions.removalTitle'), subtitle: t('visitorVersions.removalBody'),
            footer: <ModalCardFooterActions note={t('visitorVersions.removalNote')} cancel={{ onPress: onClose, disabled: busy, testID: 'visitor-removal.cancel' }}>
                <RoundButton testID="visitor-removal.go" title={t('visitorVersions.removalGo')} disabled={none} loading={busy} onPress={() => void removeRef.current()} />
            </ModalCardFooterActions> });
    }, [busy, none, onClose, setChrome]);
    return (
        <View style={[styles.root, { paddingHorizontal: gutter }]}>
            {flags.map(({ change, version }) => {
                const found = lines === 'loading' ? null : lines?.[change.key] ?? null;
                const shown = servedChoice(version);
                return (
                    <View key={change.key} style={styles.flag}>
                        <View style={styles.picture}>{shown ? <VersionPicture version={shown} heightPx={48} /> : null}</View>
                        <View style={styles.row}>
                            <CheckRow testID={`visitor-removal.${change.key}`} title={changeTitle(change)} checked={!left.has(change.key)} disabled={busy}
                                onChange={(checked) => setLeft((was) => { const next = new Set(was); if (checked) next.delete(change.key); else next.add(change.key); return next; })} />
                            <Text variant="body" style={styles.quiet}>{`${audienceWords(version)} · ${t('visitorVersions.quietFor', { days: flagQuietDays(change, nowMs) })}`}</Text>
                            {found?.slice(0, 3).map((line) => <Text key={`${line.path}:${line.line}`} style={styles.line} numberOfLines={1} ellipsizeMode="middle">{`${line.path}:${line.line}`}</Text>)}
                            {found && found.length > 3 ? <Text variant="body" style={styles.quiet}>{t('visitorVersions.usedMore', { count: found.length - 3 })}</Text> : null}
                        </View>
                    </View>
                );
            })}
            {lines === null ? <Text variant="body" style={styles.quiet}>{t('visitorVersions.codeAway')}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { paddingBottom: theme.space.s16, gap: theme.space.s14 },
    flag: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s14 },
    picture: { width: 72 },
    row: { flex: 1, minWidth: 0, gap: theme.space.s4 },
    quiet: { color: theme.colors.text.secondary },
    line: { ...Typography.mono(), fontSize: 12, lineHeight: 18, color: theme.colors.text.secondary },
}));
