export type InlineDiffVirtualizationThresholds = Readonly<{
    lineThreshold: number;
    reviewCommentsLineThreshold: number;
    byteThreshold: number;
}>;

const INLINE_DIFF_VIRTUALIZATION_THRESHOLDS: InlineDiffVirtualizationThresholds = Object.freeze({
    lineThreshold: 400,
    reviewCommentsLineThreshold: 120,
    byteThreshold: 120_000,
});

export function useInlineDiffVirtualizationThresholds(): InlineDiffVirtualizationThresholds {
    return INLINE_DIFF_VIRTUALIZATION_THRESHOLDS;
}
