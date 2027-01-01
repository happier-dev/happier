import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useArtifacts, useArtifactsLoaded } from '@/sync/domains/state/storage';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** A file of this person as it is saved now. */
export type ChosenFile = Readonly<{ artifactId: string; title: string; headerVersion: number; bodyVersion: number; savedAt: number }>;

export const savedDay = (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { day: 'numeric', month: 'long',
    ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });

/** Every file with a kept edition, the newest first. */
export const readChosenFiles = (artifacts: readonly DecryptedArtifact[]): ChosenFile[] => artifacts.flatMap(({ id, title, headerVersion, bodyVersion, updatedAt }) =>
    bodyVersion === undefined ? [] : [{ artifactId: id, title: title || t('artifacts.untitled'), headerVersion, bodyVersion, savedAt: updatedAt }]);

type SheetProps = Readonly<{ chosenId: string | null; onChoose: (file: ChosenFile) => void }>;

export function showChooseFileSheet(props: SheetProps): void {
    Modal.show({
        component: ChooseFileSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { width: 460 }, testID: 'choose-file' },
        props,
    });
}

/** "Choose a file" (lab agents-at-work, story 4): the person's files with the day each was saved. */
function ChooseFileSheet({ chosenId, onChoose, setChrome, onClose }: SheetProps & CustomModalInjectedProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const inventory = useArtifactInventoryRead(true, 'browserListed');
    const loaded = useArtifactsLoaded('browserListed');
    const artifacts = useArtifacts('browserListed');
    const files = React.useMemo(() => readChosenFiles(artifacts), [artifacts]);
    const [picked, pick] = React.useState(chosenId);
    const file = files.find(row => row.artifactId === picked);
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title: t('repeatResult.reuse.chooseTitle'),
            footer: <ModalCardFooterActions phoneCancel note={null} cancel={{ onPress: onClose }}>
                <RoundButton testID="choose-file.open" title={t('common.open')} disabled={file === undefined} onPress={() => { if (file) { onChoose(file); onClose(); } }} />
            </ModalCardFooterActions> });
    }, [file, onChoose, onClose, setChrome]);
    return <View style={[styles.body, { paddingHorizontal: gutter }]}>
        {files.length > 0 ? <CorePluginUiPresentationScope>
            <HappierRadioChoiceList theme={pluginTheme} accessibilityLabel={t('repeatResult.reuse.chooseTitle')} testIDPrefix="choose-file" value={file ? picked : null} onChange={pick}
                options={files.map(row => ({ id: row.artifactId, title: row.title, description: t('repeatResult.reuse.savedOn', { date: savedDay(row.savedAt) }) }))} />
        </CorePluginUiPresentationScope> : <Text testID="choose-file.state" variant="body" style={styles.quiet} accessibilityLiveRegion="polite">
            {inventory.failed ? t('artifacts.browser.loadFailedTitle') : loaded ? t('repeatResult.reuse.noFiles') : t('common.loading')}
        </Text>}
        {files.length === 0 && inventory.failed ? <RoundButton testID="choose-file.retry" size="small" display="secondary" title={t('common.retry')} onPress={inventory.retry} /> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12, gap: theme.space.s8, alignItems: 'stretch' },
    quiet: { color: theme.colors.text.secondary },
}));
