import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { CopiedPill } from '@/components/ui/copy/CopiedPill';
import { COPY_ICON_BUTTON_SIZE } from '@/components/ui/copy/CopyIconButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import { alertActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { isClipboardWriteCopied, type ClipboardStringInput } from '@/utils/ui/clipboard';

import type { MarkdownTableContent } from './MarkdownTableRows';
import {
    serializeMarkdownTable,
    serializeMarkdownTableAlignedText,
    serializeMarkdownTableCsv,
    serializeMarkdownTableHtml,
    serializeMarkdownTableHeaderPreview,
} from './serializeMarkdownTable';

const TABLE_COPY_FORMATS = {
    // `name` is the menu row under "Copy table as" (the heading already says "copy"); `label` finishes "Copied as …".
    markdown: { name: () => 'Markdown', label: () => 'Markdown', serialize: serializeMarkdownTable },
    csv: { name: () => 'CSV', label: () => 'CSV', serialize: serializeMarkdownTableCsv },
    aligned: { name: () => t('markdown.table.alignedTextTitle'), label: () => t('markdown.table.alignedText'), serialize: serializeMarkdownTableAlignedText },
    html: { name: () => 'HTML', label: () => 'HTML', serialize: serializeMarkdownTableHtml },
} as const;

type TableCopyFormat = keyof typeof TABLE_COPY_FORMATS;

function isTableCopyFormat(id: string): id is TableCopyFormat {
    return Object.hasOwn(TABLE_COPY_FORMATS, id);
}

export const MARKDOWN_TABLE_ACTION_ICON_SIZE = 14;

/** The inline table and its reader use the same format menu and clipboard path. */
export function MarkdownTableCopyFooter({ headers, rows, alignments, beforeCopy }: MarkdownTableContent & Readonly<{
    beforeCopy?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const triggerRef = React.useRef<unknown>(null);
    const setTriggerRef = React.useCallback((control: unknown) => { triggerRef.current = control; }, []);
    const writeClipboard = useClipboardWriteResult();
    const { clearCopiedFeedback, copiedKey, markCopied } = useHappierCopyFeedback();
    const copied = copiedKey !== null && isTableCopyFormat(copiedKey);

    async function writeFormat(format: TableCopyFormat, value: string | ClipboardStringInput) {
        const result = await writeClipboard(value);
        if (isClipboardWriteCopied(result)) {
            markCopied(format);
            return;
        }
        clearCopiedFeedback();
        if (result.ok) return;
        alertActionExecutionFailure(result, {
            fallbackMessage: t('markdown.copyFailed'),
            recovery: result.errorCode === 'clipboard_unavailable' ? {
                label: t('common.retry'),
                onPress: () => { void writeFormat(format, value); },
            } : undefined,
        });
    }

    function copyFormat(format: TableCopyFormat) {
        return writeFormat(format, TABLE_COPY_FORMATS[format].serialize({ headers, rows, alignments }));
    }

    const selectFormat = (id: string) => {
        if (!isTableCopyFormat(id)) return;
        // The menu's ordinary close-and-activate defers to another frame. Clipboard writes need this press stack.
        void copyFormat(id);
        setOpen(false);
    };

    return (
        <View style={styles.footer}>
            {beforeCopy}
            <View style={styles.copyControl}>
                <IconButton
                    testID="markdown-table-copy"
                    size={COPY_ICON_BUTTON_SIZE}
                    iconSize={MARKDOWN_TABLE_ACTION_ICON_SIZE}
                    variant="plain"
                    onPress={() => copyFormat('markdown')}
                    accessibilityLabel={t('markdown.table.copyMarkdown')}
                    icon={<Icon name={copied ? 'check' : 'copy'} size={MARKDOWN_TABLE_ACTION_ICON_SIZE}
                        color={copied ? theme.colors.state.success.foreground : theme.colors.text.secondary} />}
                />
                <View ref={anchorRef} collapsable={false}>
                    <IconButton
                        testID="markdown-table-copy-menu"
                        size={COPY_ICON_BUTTON_SIZE}
                        iconSize={MARKDOWN_TABLE_ACTION_ICON_SIZE}
                        variant="plain"
                        controlRef={setTriggerRef}
                        onPress={() => setOpen(!open)}
                        expanded={open}
                        hasPopup="menu"
                        accessibilityLabel={t('markdown.table.copyAs')}
                        iconName="caret-down"
                    />
                </View>
                {open ? (
                    <DropdownMenu
                        open={open}
                        onOpenChange={setOpen}
                        closeOnSelect={false}
                        onSelect={selectFormat}
                        items={(Object.keys(TABLE_COPY_FORMATS) as TableCopyFormat[]).map((id) => {
                            const preview = id === 'html' ? t('markdown.table.htmlPurpose')
                                : serializeMarkdownTableHeaderPreview(headers, id);
                            return {
                                id,
                                testID: `markdown-table-copy-${id}`,
                                title: TABLE_COPY_FORMATS[id].name(),
                                subtitle: preview,
                                subtitleLines: 1,
                                checked: id === 'markdown',
                                category: t('markdown.table.copyAs'),
                            };
                        })}
                        // Headed by what it does; beside the control, so the table it copies stays in view.
                        showCategoryTitles
                        variant="slim"
                        placement="auto-horizontal"
                        matchTriggerWidth={false}
                        popoverAnchorAlign="end"
                        popoverPhonePresentation="sheet"
                        popoverAccessibilityLabel={t('markdown.table.copyAs')}
                        popoverAnchorRef={anchorRef}
                        popoverFocusReturnRef={triggerRef}
                    />
                ) : null}
            </View>
            {copied ? (
                <CopiedPill visible style={styles.copyFeedback} testID="markdown-table-copy-feedback"
                    label={t('markdown.table.copiedFormat', { format: TABLE_COPY_FORMATS[copiedKey].label() })} />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    footer: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: theme.space.s4,
        paddingHorizontal: theme.space.s4,
        paddingVertical: theme.space.s2,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
    },
    copyControl: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    copyFeedback: {
        position: 'absolute',
        bottom: '100%',
        right: theme.space.s4,
        maxWidth: '100%',
    },
}));
