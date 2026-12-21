import { describe, expect, it } from 'vitest';

import { settingsDefaults } from '@/sync/domains/settings/settings';

import { buildAccountSettingsSnapshot } from './buildAccountSettingsSnapshot';

describe('buildAccountSettingsSnapshot', () => {
    it('reports deliberate transcript tuning preferences and omits retained runtime tuning', () => {
        const snapshot = buildAccountSettingsSnapshot({
            ...settingsDefaults,
            transcriptToolCallsCollapsedPreviewCount: 10,
            transcriptPendingQueueMaxHeightPx: 120,
            transcriptPendingQueueExpandedMaxHeightPx: 700,
            transcriptPendingQueueReorderRowHeightPx: 48,
            transcriptPendingMessageCollapseThresholdChars: 400,
            transcriptPendingMessageCollapsedLines: 5,
            transcriptStreamingCoalesceWindowMs: 50,
            transcriptStreamingCoalesceMaxBatchSize: 500,
            transcriptThinkingPulseStaleMs: 300_000,
            transcriptMotionFreshnessMs: 10_000,
            transcriptScrollPinOffsetThresholdPx: 200,
            transcriptScrollJumpToBottomMinNewCount: 5,
        });

        expect(snapshot.properties.acct_setting__transcriptToolCallsCollapsedPreviewCount).toBe('large');
        expect(snapshot.properties.acct_setting__transcriptPendingQueueMaxHeightPx).toBeUndefined();
        expect(snapshot.properties.acct_setting__transcriptPendingQueueExpandedMaxHeightPx).toBeUndefined();
        expect(snapshot.properties.acct_setting__transcriptPendingQueueReorderRowHeightPx).toBeUndefined();
        expect(snapshot.properties.acct_setting__transcriptPendingMessageCollapseThresholdChars).toBeUndefined();
        expect(snapshot.properties.acct_setting__transcriptPendingMessageCollapsedLines).toBeUndefined();
        expect(snapshot.properties.acct_setting__transcriptStreamingCoalesceWindowMs).toBe('large');
        expect(snapshot.properties.acct_setting__transcriptStreamingCoalesceMaxBatchSize).toBe('large');
        expect(snapshot.properties.acct_setting__transcriptThinkingPulseStaleMs).toBe('large');
        expect(snapshot.properties.acct_setting__transcriptMotionFreshnessMs).toBe('small');
        expect(snapshot.properties.acct_setting__transcriptScrollPinOffsetThresholdPx).toBe('large');
        expect(snapshot.properties.acct_setting__transcriptScrollJumpToBottomMinNewCount).toBe('large');
    });

    it('reports replay and attachment preferences and omits retained SCM and editor tuning', () => {
        const snapshot = buildAccountSettingsSnapshot({
            ...settingsDefaults,
            scmReviewMaxFiles: 80,
            scmReviewMaxChangedLines: 5_000,
            scmDiffCacheMaxEntries: 5,
            scmDiffCacheMaxTotalBytes: 100 * 1024 * 1024,
            scmReviewPrefetchAheadCountWeb: 40,
            scmReviewPrefetchBehindCountWeb: 2,
            scmReviewPrefetchAheadCountNative: 20,
            scmReviewPrefetchBehindCountNative: 1,
            scmReviewPrefetchConcurrency: 6,
            scmReviewPrefetchDebounceMs: 20,
            scmSessionAutoRefreshIntervalMs: 15 * 60 * 1000,
            scmFilesAutoRefreshIntervalMs: 10 * 1000,
            filesDiffFileListVirtualizationMinFiles: 5,
            filesDiffInlineVirtualizationLineThreshold: 1_000,
            filesDiffInlineVirtualizationByteThreshold: 500_000,
            filesDiffFoldingContextThreshold: 40,
            filesDiffFoldingContextRadius: 8,
            filesDiffIntraLineWordDiffMaxPatchLines: 5_000,
            filesDiffIntraLineWordDiffMaxPairs: 1_000,
            filesDiffIntraLineWordDiffMaxLineLength: 4_000,
            filesDiffTokenizationMaxBytes: 1_000_000,
            filesDiffTokenizationMaxLines: 20_000,
            filesDiffTokenizationMaxLineLength: 8_000,
            filesCodeViewJsonInferenceMaxBytes: 100_000,
            filesImagePreviewCacheMaxEntries: 100,
            filesImagePreviewCacheMaxTotalBytes: 50 * 1024 * 1024,
            filesImagePreviewMaxBytes: 10 * 1024 * 1024,
            filesEditorChangeDebounceMs: 50,
            filesEditorBridgeMaxChunkBytes: 128_000,
            sessionReplayRecentMessagesCount: 600,
            sessionReplayMaxSeedChars: 300_000,
            executionRunsGuidanceMaxChars: 6_000,
            attachmentsUploadsMaxFileBytes: 100 * 1024 * 1024,
        });

        expect(snapshot.properties.acct_setting__scmReviewMaxFiles).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewMaxChangedLines).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmDiffCacheMaxEntries).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmDiffCacheMaxTotalBytes).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewPrefetchAheadCountWeb).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewPrefetchBehindCountWeb).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewPrefetchAheadCountNative).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewPrefetchBehindCountNative).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewPrefetchConcurrency).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmReviewPrefetchDebounceMs).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmSessionAutoRefreshIntervalMs).toBeUndefined();
        expect(snapshot.properties.acct_setting__scmFilesAutoRefreshIntervalMs).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffFileListVirtualizationMinFiles).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffInlineVirtualizationLineThreshold).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffInlineVirtualizationByteThreshold).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffFoldingContextThreshold).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffFoldingContextRadius).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffIntraLineWordDiffMaxPatchLines).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffIntraLineWordDiffMaxPairs).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffIntraLineWordDiffMaxLineLength).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffTokenizationMaxBytes).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffTokenizationMaxLines).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesDiffTokenizationMaxLineLength).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesCodeViewJsonInferenceMaxBytes).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesImagePreviewCacheMaxEntries).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesImagePreviewCacheMaxTotalBytes).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesImagePreviewMaxBytes).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesEditorChangeDebounceMs).toBeUndefined();
        expect(snapshot.properties.acct_setting__filesEditorBridgeMaxChunkBytes).toBeUndefined();
        expect(snapshot.properties.acct_setting__sessionReplayRecentMessagesCount).toBe('large');
        expect(snapshot.properties.acct_setting__sessionReplayMaxSeedChars).toBe('large');
        expect(snapshot.properties.acct_setting__executionRunsGuidanceMaxChars).toBe('large');
        expect(snapshot.properties.acct_setting__attachmentsUploadsMaxFileBytes).toBe('large');
    });
});
