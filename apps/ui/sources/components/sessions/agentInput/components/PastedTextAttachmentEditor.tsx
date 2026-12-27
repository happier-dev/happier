import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t, usePreferredLanguage } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

import type { AgentInputPastedTextAttachment } from '../agentInputContracts';
import { AgentInputContentPopover } from './AgentInputContentPopover';

type Props = Readonly<{
    label: string;
    attachment: AgentInputPastedTextAttachment;
    anchorRef: React.RefObject<unknown>;
    onSave: (text: string) => boolean;
    onPasteInline: (text: string) => void;
    onRemove: () => void;
    onClose: () => void;
}>;

export function PastedTextAttachmentEditor({ label, attachment, anchorRef, onSave, onPasteInline, onRemove, onClose }: Props) {
    usePreferredLanguage();
    const readText = useEventCallback(attachment.readText);
    const [buffer, setBuffer] = React.useState<Readonly<{ original: string; text: string }> | 'unavailable' | null>(null);
    React.useEffect(() => {
        let open = true;
        void readText().then((sourceText) => {
            if (open) setBuffer({ original: sourceText, text: sourceText });
        }, () => {
            if (open) setBuffer('unavailable');
        });
        return () => { open = false; };
    }, [readText]);
    const original = buffer && buffer !== 'unavailable' ? buffer.original : undefined;
    const lines = React.useMemo(() => {
        if (original === undefined) return undefined;
        let count = 1;
        for (const _ of original.matchAll(/\r\n|\r|\n/g)) count++;
        return count;
    }, [original]);
    const size = formatHappierDataBytes(attachment.bytes, { kind: 'storage', locale: getAppFormattingLocale() });
    const draft = buffer === 'unavailable' ? null : buffer;

    return (
        <AgentInputContentPopover
            open
            autoFocusOnOpen={false}
            anchorRef={anchorRef}
            phonePresentation="sheet"
            header={{ title: label }}
            onRequestClose={onClose}
            testID="pasted-text-attachment-editor"
            keyboardShouldPersistTaps="handled"
            content={({ maxHeight }) => (
                <View style={styles.body}>
                    <Text variant="meta" style={styles.meta}>
                        {lines === undefined ? size : `${size} · ${t('detailsSurface.file.lines', { count: lines })}`}
                    </Text>
                    {buffer === 'unavailable' ? (
                        <Text accessibilityLiveRegion="polite">{t('attachments.alerts.sourceMissingBody')}</Text>
                    ) : !draft ? (
                        <Text accessibilityLiveRegion="polite">{t('common.loading')}</Text>
                    ) : (
                        <TextInput
                            autoFocus
                            multiline
                            accessibilityLabel={label}
                            testID="pasted-text-attachment-content"
                            value={draft.text}
                            onChangeText={text => setBuffer({ ...draft, text })}
                            style={[styles.input, { height: Math.max(70, Math.min(240, maxHeight - 108)) }]}
                        />
                    )}
                    {/* The reversible moves read first and quiet; the one primary closes the row on its own edge. */}
                    <View style={styles.actions}>
                        <ToolbarButton label={t('composerReferences.pasteInline')} disabled={!draft}
                            onPress={() => { if (draft) onPasteInline(draft.text); }} testID="pasted-text-attachment-inline" />
                        <ToolbarButton label={t('common.remove')} onPress={onRemove} testID="pasted-text-attachment-remove" />
                        <View style={styles.actionsSpacer} />
                        <ToolbarButton label={t('composerReferences.pasteSaveChanges')} tone="primary" disabled={!draft}
                            onPress={() => { if (draft && (draft.text === draft.original || onSave(draft.text))) onClose(); }}
                            testID="pasted-text-attachment-save" />
                    </View>
                </View>
            )}
        />
    );
}

const styles = StyleSheet.create((theme) => ({
    body: { paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s16, gap: theme.space.s10 },
    // Size and lines: the fact the person checks before editing, quiet and in tabular figures.
    meta: { color: theme.colors.text.tertiary, ...Typography.tabular() },
    // The text itself on a faint well: the editor reads as the content, not as a form field.
    input: {
        ...Typography.variant('body'),
        ...Typography.mono(),
        color: theme.colors.input.text,
        backgroundColor: theme.colors.surface.inset,
        borderColor: theme.colors.border.strong,
        borderWidth: 1,
        borderRadius: theme.borderRadius.lg,
        paddingVertical: theme.space.s8,
        paddingHorizontal: theme.space.s10,
        textAlignVertical: 'top',
    },
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    actionsSpacer: { flex: 1 },
}));
