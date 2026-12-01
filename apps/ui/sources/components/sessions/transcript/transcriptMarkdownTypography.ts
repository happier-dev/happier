import { Platform } from 'react-native';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import { HAPPIER_TYPE_SCALE } from '@happier-dev/plugin-ui/presentation/typeScale';

/**
 * Transcript body text. A finger reads it at 16/24, the phone-native size; a precise pointer (desktop
 * and desktop web) reads it at the interface `reading` role, as Linear and Capy set chat text. Which
 * one applies is the shared primary-pointer fact (`useHappierTouchPrimaryPointer`), never a local media
 * check.
 */
export type TranscriptMarkdownTextStyle = Readonly<{ fontSize: number; lineHeight: number }>;

export const TRANSCRIPT_MARKDOWN_TEXT_STYLES: Readonly<Record<'touch' | 'precise', TranscriptMarkdownTextStyle>> = Object.freeze({
    touch: Object.freeze({ fontSize: 16, lineHeight: 24 }),
    precise: Object.freeze({ fontSize: HAPPIER_TYPE_SCALE.reading.fontSize, lineHeight: HAPPIER_TYPE_SCALE.reading.lineHeight }),
});

/** The touch metrics: the size every native platform reads, and the conservative size estimates start from. */
export const transcriptMarkdownTextStyle: TranscriptMarkdownTextStyle = TRANSCRIPT_MARKDOWN_TEXT_STYLES.touch;

/** Transcript body metrics for this device's primary pointer; a stable frozen object per pointer kind. */
export function useTranscriptMarkdownTextStyle(): TranscriptMarkdownTextStyle {
    return useHappierTouchPrimaryPointer(Platform.OS) ? TRANSCRIPT_MARKDOWN_TEXT_STYLES.touch : TRANSCRIPT_MARKDOWN_TEXT_STYLES.precise;
}
