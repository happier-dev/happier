import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

import { ArtifactQuotaNotice } from '@/components/artifacts/ArtifactQuotaNotice';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FileIcon } from '@/components/ui/media/FileIcon';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ModalCardFrame } from '@/modal/components/card/ModalCardFrame';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { useSaveWorkspaceFileAsArtifact } from './useSaveWorkspaceFileAsArtifact';

export type SaveFileAsArtifactDialogProps = CustomModalInjectedProps & Readonly<{
    source: Parameters<typeof useSaveWorkspaceFileAsArtifact>[0];
    /** Where the copy comes from, in one quiet line ("docs › specs · 1.8 MB · from MacBook Pro"). */
    sourceFacts: string;
    /** Opens the created Artifact. */
    onOpenArtifact?: (artifactId: string) => void | Promise<void>;
    onOpenLatest?: () => void;
    /** The copy is kept to be shared: the window says so, and the share window that follows asks who gets it. */
    share?: boolean;
}>;

/**
 * Save as Artifact… (lab AD1s): the crossing from a file to an Artifact is an explicit copy, so the
 * consequence is said first, the title is the file's name until changed, and Only you is the default.
 */
/** The one way Save as Artifact… opens, for a file page and for a folder row alike. */
export function useOpenSaveFileAsArtifactDialog() {
    const commandBridge = useCurrentUiContextCommandBridge();
    return React.useCallback((props: Omit<SaveFileAsArtifactDialogProps, keyof CustomModalInjectedProps>) => {
        Modal.show({ component: SaveFileAsArtifactDialog, props, commandBridge });
    }, [commandBridge]);
}

export function SaveFileAsArtifactDialog(props: SaveFileAsArtifactDialogProps) {
    const { theme } = useUnistyles();
    const model = useSaveWorkspaceFileAsArtifact(props.source);
    // Mounting the dialog is opening it: the model's mounted Action execution binds while it is open.
    const opened = React.useRef(false);
    React.useEffect(() => {
        if (opened.current) return;
        opened.current = true;
        model.open();
    });
    const fileName = props.source.filePath.split(/[\\/]/).filter(Boolean).at(-1) ?? props.source.filePath;
    const status = model.status;
    // Once the copy exists it can be opened, even when sharing it with the Team then failed or waits for approval.
    const savedId = model.receipt?.artifactId ?? null;
    const close = () => { model.dismiss(); props.onClose(); };
    const [sharing, setSharing] = React.useState(false);
    const openKept = async (artifactId: string) => {
        if (!props.onOpenArtifact) return;
        if (!props.share) { props.onClose(); void props.onOpenArtifact(artifactId); return; }
        // The share window reads the kept copy first. This one stays, busy, until that one stands.
        setSharing(true);
        try { await props.onOpenArtifact(artifactId); } finally { props.onClose(); }
    };
    const submit = async () => {
        const artifactId = await model.submit();
        if (artifactId) await openKept(artifactId);
    };
    // Who can see it: the source's Team when it has one. While that is read the choice keeps its place with
    // Only you; when it can't be read the copy stays private and the line says why (never a guessed Team).
    const audience = props.share ? null : model.team ? [
        { id: 'private' as const, label: t('files.pane.page.artifactOnlyYou') },
        { id: 'team' as const, label: model.team.name },
    ] : model.audienceLoading || model.audienceUnavailable ? [
        { id: 'private' as const, label: t('files.pane.page.artifactOnlyYou') },
    ] : null;
    const shareFailed = status.kind === 'failed' && status.receipt !== undefined && model.team !== null;
    const quota = status.kind === 'failed' && !status.receipt ? status.failure.quota : undefined;
    const statusLine = model.sourceChanged ? null
        : shareFailed && model.team ? t('files.pane.page.artifactShareFailed', { team: model.team.name })
        : status.kind === 'failed' && !quota ? t('files.pane.page.artifactFailed')
        : status.kind === 'approval' ? t('files.pane.page.artifactApproval') : null;
    return (
        <ModalCardFrame
            testID="save-as-artifact-dialog"
            title={t(props.share ? 'files.pane.page.artifactShareTitle' : 'files.pane.page.artifactTitle')}
            subtitle={model.folder ? t('files.pane.page.artifactFolderDescription')
                : t(props.share ? 'files.pane.page.artifactShareDescription' : 'files.pane.page.artifactDescription')}
            onClose={close}
            dimensions={{ width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, size: 'dialog' }}
            footer={(
                <View style={styles.footer}>
                    {statusLine ? <Text testID="save-as-artifact-status" style={[styles.status, status.kind === 'failed' ? { color: theme.colors.state.danger.textForeground } : null]}>{statusLine}</Text> : null}
                    <RoundButton testID="save-as-artifact-cancel" display="inverted" title={t('common.cancel')} onPress={close} />
                    {savedId && props.onOpenArtifact && !sharing ? (
                        // The copy exists: Open it; when only sharing failed, sharing again is the one primary.
                        <RoundButton testID="save-as-artifact-open" title={t('files.pane.page.artifactOpen')}
                            display={shareFailed ? 'inverted' : undefined}
                            onPress={() => { void openKept(savedId); }} />
                    ) : null}
                    {model.sourceChanged ? (props.onOpenLatest ? (
                        <RoundButton testID="save-as-artifact-open-latest" title={t('files.pane.page.artifactOpenLatest')}
                            onPress={() => { close(); props.onOpenLatest?.(); }} />
                    ) : null) : shareFailed ? (
                        <RoundButton testID="save-as-artifact-retry-share" title={t('common.retry')}
                            disabled={!model.canSubmit} loading={model.busy} onPress={() => { void submit(); }} />
                    ) : savedId && props.onOpenArtifact && !sharing ? null : (
                        <RoundButton testID="save-as-artifact-save" title={t(props.share ? 'common.continue' : 'files.pane.page.artifactSave')}
                            disabled={!model.canSubmit || sharing} loading={model.busy || sharing} onPress={() => { void submit(); }} />
                    )}
                </View>
            )}
        >
            <View style={styles.body}>
                {quota ? <ArtifactQuotaNotice testID="save-as-artifact-quota" placement="inline" quota={quota} onOpenUsage={close} /> : null}
                <View testID="save-as-artifact-source" style={[styles.source, { backgroundColor: theme.colors.surface.inset }]}>
                    {model.folder ? <Icon name="folder" size={20} color={theme.colors.text.secondary} />
                        : <FileIcon fileName={fileName} size={20} appearance="line" />}
                    <View style={styles.sourceText}>
                        <Text style={styles.sourceName} numberOfLines={1}>{fileName}</Text>
                        {props.sourceFacts ? <Text style={styles.sourceFacts} numberOfLines={1}>{props.sourceFacts}</Text> : null}
                    </View>
                </View>
                {model.previousPictureMayRemain ? (
                    <Text testID="save-as-artifact-previous-picture" style={styles.hint}>{t('files.pane.page.previousPictureMayRemain')}</Text>
                ) : null}
                {model.sourceChanged ? (
                    // Said beside the file it is about: a whole sentence doesn't fit next to the buttons on a phone.
                    <Text testID="save-as-artifact-source-changed" accessibilityRole="alert" style={styles.changed}>{t('files.pane.page.artifactSourceChanged')}</Text>
                ) : null}
                <View style={styles.field}>
                    <Text nativeID="save-as-artifact-title-label" style={styles.label}>{t('files.pane.page.artifactTitleLabel')}</Text>
                    <FieldTextInput testID="save-as-artifact-title" value={model.title} onChangeText={model.setTitle}
                        accessibilityLabel={t('files.pane.page.artifactTitleLabel')}
                        accessibilityLabelledBy="save-as-artifact-title-label" editable={model.canEditFields}
                        returnKeyType="done" onSubmitEditing={() => { void submit(); }} />
                </View>
                {model.folder ? (
                    // A folder publishes the page it opens with and every file beside it, as one HTML Artifact.
                    <View style={styles.field}>
                        <Text nativeID="save-as-artifact-entrypoint-label" style={styles.label}>{t('files.pane.page.artifactEntrypointLabel')}</Text>
                        <FieldTextInput testID="save-as-artifact-entrypoint" value={model.entrypoint} onChangeText={model.setEntrypoint}
                            accessibilityLabel={t('files.pane.page.artifactEntrypointLabel')}
                            accessibilityLabelledBy="save-as-artifact-entrypoint-label" editable={model.canEditFields}
                            returnKeyType="done" onSubmitEditing={() => { void submit(); }} />
                    </View>
                ) : null}
                {audience ? (
                    <View style={styles.field}>
                        <Text style={styles.label}>{t('files.pane.page.artifactAudience')}</Text>
                        <SegmentedTabBar
                            testIDPrefix="save-as-artifact-audience"
                            role="radiogroup"
                            accessibilityLabel={t('files.pane.page.artifactAudience')}
                            tabs={audience}
                            activeTabId={model.visibility}
                            onSelectTab={model.setVisibility}
                            segmentSizing="content"
                        />
                        {model.audienceUnavailable && !model.team ? (
                            <Text testID="save-as-artifact-audience-unavailable" style={styles.hint}>{t('files.pane.page.artifactAudienceUnavailable')}</Text>
                        ) : null}
                    </View>
                ) : null}
            </View>
        </ModalCardFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s4,
        gap: theme.space.s16,
    },
    source: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s12,
        borderRadius: HAPPIER_PAGE_METRICS.sheetRadiusPx,
    },
    sourceText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    sourceName: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    sourceFacts: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    changed: {
        ...Typography.variant('body'),
        color: theme.colors.text.primary,
    },
    field: {
        gap: theme.space.s6,
    },
    label: {
        ...Typography.variant('label'),
        color: theme.colors.text.secondary,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
    },
    hint: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    status: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flex: 1,
        minWidth: 0,
    },
}));
