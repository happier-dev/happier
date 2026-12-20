import * as React from 'react';
import { Platform } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { HAPPIER_TRANSCRIPT_TEXT } from '@happier-dev/plugin-ui/presentation/typeScale';

import { MULTI_TEXT_INPUT_BASE_LINE_HEIGHT } from '@/components/ui/forms/multiTextInputTypography';

/**
 * Transcript body text, from the type-scale owner's transcript step (`HAPPIER_TRANSCRIPT_TEXT`): 16/24 under a finger,
 * 15/22 under a precise pointer (desktop and desktop web). Which one applies is the shared primary-pointer fact
 * (`useHappierTouchPrimaryPointer`), never a local media check. The composer's field reads the same style.
 */
export type TranscriptMarkdownTextStyle = Readonly<{ fontSize: number; lineHeight: number }>;

export const TRANSCRIPT_MARKDOWN_TEXT_STYLES: Readonly<Record<'touch' | 'precise', TranscriptMarkdownTextStyle>> = Object.freeze({
    touch: HAPPIER_TRANSCRIPT_TEXT.touch,
    precise: HAPPIER_TRANSCRIPT_TEXT.precise,
});

/** The touch metrics: the size every native platform reads, and the conservative size estimates start from. */
export const transcriptMarkdownTextStyle: TranscriptMarkdownTextStyle = TRANSCRIPT_MARKDOWN_TEXT_STYLES.touch;

/** Transcript body metrics for this device's primary pointer; a stable frozen object per pointer kind. */
export function useTranscriptMarkdownTextStyle(): TranscriptMarkdownTextStyle {
    return useHappierTouchPrimaryPointer(Platform.OS) ? TRANSCRIPT_MARKDOWN_TEXT_STYLES.touch : TRANSCRIPT_MARKDOWN_TEXT_STYLES.precise;
}

/**
 * The composer's field (typed text and placeholder): the transcript body's size for the same pointer, so what is typed
 * reads as it will once sent (owner, 2026-12-01: 15 desktop, 16 phone), on the composer's own line so a phone
 * composer keeps its height.
 */
export const COMPOSER_FIELD_TEXT_STYLES: Readonly<Record<'touch' | 'precise', TranscriptMarkdownTextStyle>> = Object.freeze({
    touch: Object.freeze({ fontSize: HAPPIER_TRANSCRIPT_TEXT.touch.fontSize, lineHeight: MULTI_TEXT_INPUT_BASE_LINE_HEIGHT }),
    precise: Object.freeze({ fontSize: HAPPIER_TRANSCRIPT_TEXT.precise.fontSize, lineHeight: MULTI_TEXT_INPUT_BASE_LINE_HEIGHT }),
});

/** A composer embedded as a document field can use the enclosing form's type scale. */
export const ComposerFieldTextStyleContext = React.createContext<TranscriptMarkdownTextStyle | null>(null);

/** The composer field's metrics for its host or the device's primary pointer. */
export function useComposerFieldTextStyle(): TranscriptMarkdownTextStyle {
    const embeddedStyle = React.useContext(ComposerFieldTextStyleContext);
    const touch = useHappierTouchPrimaryPointer(Platform.OS);
    return embeddedStyle ?? (touch ? COMPOSER_FIELD_TEXT_STYLES.touch : COMPOSER_FIELD_TEXT_STYLES.precise);
}
