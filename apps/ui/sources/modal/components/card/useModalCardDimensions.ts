import * as React from 'react';
import { useWindowDimensions } from 'react-native';
import { HAPPIER_FLOW_SHEET_PLACEMENT, HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { useModalContentViewport } from '../../context/ModalBoundaryContext';

export type ModalCardSizePreset = 'dialog' | 'md' | 'lg';

export type ModalCardDimensions = Readonly<{
    width: number;
    maxHeight: number;
}>;

export type ModalCardDimensionOptions = Readonly<{
    fullscreen?: boolean;
    /** A bottom sheet grows to the status-area bound before its body scrolls. */
    sheet?: boolean;
    size?: ModalCardSizePreset;
    width?: number;
    maxHeightRatio?: number;
    viewportMargin?: number | Readonly<{ horizontal?: number; vertical?: number }>;
    /**
     * The shell holds the card's top edge in the upper part of the window (`webPlacement: 'top'`, a flow or a command
     * surface): its bound is what remains under that top edge, less the gap it keeps at the bottom. The value is how
     * many top-placed cards lie under this one (0 for the first); each steps it down so the one beneath keeps its title.
     */
    topPlacementDepth?: number;
}>;

type ModalCardDimensionPreset = Readonly<{
    minWidth: number;
    maxWidth: number;
    minHeight: number;
    maxHeight?: number;
    heightRatio: number;
}>;

const DEFAULT_MODAL_CARD_VIEWPORT_MARGIN = {
    horizontal: HAPPIER_FLOW_SHEET_PLACEMENT.viewportMarginPx,
    vertical: 48,
} as const;

const MODAL_CARD_MIN_VERTICAL_VIEWPORT_MARGIN = DEFAULT_MODAL_CARD_VIEWPORT_MARGIN.vertical;

/** The shared lab offset for top-placed web sheets, also reserved below the card. */
export const MODAL_CARD_TOP_PLACEMENT_GAP_PX = HAPPIER_FLOW_SHEET_PLACEMENT.topGapPx;
/** Deploy flow phone lab: the sheet starts immediately below the status area. */
export const MODAL_SHEET_TOP_BOUND_PX = HAPPIER_FLOW_SHEET_PLACEMENT.phoneTopBoundPx;
/** How far a top-placed card opened over another sits below it: the card beneath keeps its title band in view (lab dt13). */
export const MODAL_CARD_TOP_PLACEMENT_STACK_STEP_PX = 40;

/** The top edge of a top-placed card in a window of this height, `depth` top-placed cards over the first. */
export function resolveModalCardTopPlacementOffset(_windowHeight: number, depth: number): number {
    return MODAL_CARD_TOP_PLACEMENT_GAP_PX
        + depth * MODAL_CARD_TOP_PLACEMENT_STACK_STEP_PX;
}

/** A dialog's share of the window height: a short alert or prompt, and a value picker hung from its field. */
export const MODAL_CARD_DIALOG_HEIGHT_RATIO = 0.48;

const MODAL_CARD_PRESETS: Record<ModalCardSizePreset, ModalCardDimensionPreset> = {
    dialog: {
        minWidth: 280,
        maxWidth: HAPPIER_PAGE_METRICS.dialogWidthPx.narrow,
        minHeight: 180,
        heightRatio: MODAL_CARD_DIALOG_HEIGHT_RATIO,
    },
    md: {
        minWidth: HAPPIER_FLOW_SHEET_PLACEMENT.cardMinWidthPx,
        maxWidth: HAPPIER_PAGE_METRICS.dialogWidthPx.wide,
        minHeight: 280,
        maxHeight: HAPPIER_FLOW_SHEET_PLACEMENT.cardMaxHeightPx,
        heightRatio: 0.85,
    },
    lg: {
        minWidth: 320,
        maxWidth: 840,
        minHeight: 320,
        maxHeight: 860,
        heightRatio: 0.85,
    },
};

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function resolveModalCardDimensions(
    windowDimensions: Readonly<{ width: number; height: number }>,
    options: ModalCardDimensionOptions = {},
): ModalCardDimensions {
    const preset = options.size
        ? MODAL_CARD_PRESETS[options.size]
        : { ...MODAL_CARD_PRESETS.md, maxWidth: HAPPIER_PAGE_METRICS.dialogWidthPx.default };
    const viewportMargin = (() => {
        if (typeof options.viewportMargin === 'number') {
            return {
                horizontal: options.viewportMargin,
                vertical: Math.max(options.viewportMargin, MODAL_CARD_MIN_VERTICAL_VIEWPORT_MARGIN),
            };
        }

        return {
            horizontal: options.viewportMargin?.horizontal ?? DEFAULT_MODAL_CARD_VIEWPORT_MARGIN.horizontal,
            vertical: Math.max(
                options.viewportMargin?.vertical ?? DEFAULT_MODAL_CARD_VIEWPORT_MARGIN.vertical,
                MODAL_CARD_MIN_VERTICAL_VIEWPORT_MARGIN,
            ),
        };
    })();
    const hasWindowWidth = Number.isFinite(windowDimensions.width) && windowDimensions.width > 0;
    const hasWindowHeight = Number.isFinite(windowDimensions.height) && windowDimensions.height > 0;

    if (options.fullscreen && hasWindowWidth && hasWindowHeight) {
        return { width: windowDimensions.width, maxHeight: windowDimensions.height };
    }

    const availableWidth = hasWindowWidth
        ? Math.max(0, Math.floor(windowDimensions.width - viewportMargin.horizontal * 2))
        : preset.maxWidth;

    // Like the height minimum below, the preset's minimum width is a preference: once the window width is known the
    // card keeps at least a sheet's gutter on both sides, so a phone narrower than the minimum never cuts its edges off.
    const fittedWidth = hasWindowWidth
        ? Math.min(
            clamp(availableWidth, preset.minWidth, preset.maxWidth),
            Math.max(0, windowDimensions.width - 2 * HAPPIER_PAGE_METRICS.sheetInsetPx),
        )
        : clamp(availableWidth, preset.minWidth, preset.maxWidth);
    const width = options.width != null
        ? (hasWindowWidth
            ? Math.min(availableWidth, options.width)
            : clamp(options.width, preset.minWidth, preset.maxWidth))
        : fittedWidth;

    const topPlaced = options.topPlacementDepth !== undefined;
    const verticalReserve = topPlaced
        ? resolveModalCardTopPlacementOffset(windowDimensions.height, options.topPlacementDepth ?? 0) + MODAL_CARD_TOP_PLACEMENT_GAP_PX
        : viewportMargin.vertical * 2;
    // A top-placed card that takes its preset's height is bounded by the window under its top edge less the gap it keeps
    // below; the preset's centred share and cap don't stop it short (a flow's body scrolled with 101 px of window unused).
    // A caller that names its own ratio (a command surface) keeps that ratio and the preset's cap.
    const presetBound = !(topPlaced && options.maxHeightRatio === undefined);
    const heightRatio = options.maxHeightRatio ?? (presetBound ? preset.heightRatio : 1);
    const presetMaxHeight = presetBound ? preset.maxHeight : undefined;
    const availableHeight = hasWindowHeight
        ? Math.min(
            Math.max(0, Math.floor(windowDimensions.height - verticalReserve)),
            Math.floor(windowDimensions.height * heightRatio),
        )
        : (preset.maxHeight ?? preset.minHeight);

    // A preset minimum is only a preference when the viewport is unknown. Once
    // the host reports a real height, the card must fit inside it; enforcing the
    // preset minimum here makes short browser/Tauri windows overflow their shell.
    const maxHeight = hasWindowHeight
        ? options.sheet
            ? Math.max(0, windowDimensions.height - MODAL_SHEET_TOP_BOUND_PX)
            : Math.min(availableHeight, presetMaxHeight ?? availableHeight)
        : clamp(availableHeight, preset.minHeight, preset.maxHeight ?? availableHeight);

    return {
        width,
        maxHeight,
    };
}

const EMPTY_MODAL_CARD_DIMENSION_OPTIONS: ModalCardDimensionOptions = Object.freeze({});

export function useModalCardDimensions(options: ModalCardDimensionOptions = EMPTY_MODAL_CARD_DIMENSION_OPTIONS): ModalCardDimensions {
    const windowDimensions = useWindowDimensions();
    const modalViewport = useModalContentViewport();
    const viewport = modalViewport ?? windowDimensions;
    const fullscreen = options.fullscreen;
    const sheet = options.sheet;
    const size = options.size;
    const width = options.width;
    const maxHeightRatio = options.maxHeightRatio;
    const topPlacementDepth = options.topPlacementDepth;
    const viewportMarginNumber = typeof options.viewportMargin === 'number' ? options.viewportMargin : undefined;
    const viewportMarginHorizontal = typeof options.viewportMargin === 'object' ? options.viewportMargin.horizontal : undefined;
    const viewportMarginVertical = typeof options.viewportMargin === 'object' ? options.viewportMargin.vertical : undefined;
    return React.useMemo(
        () => {
            const normalizedOptions: ModalCardDimensionOptions = {
                ...(fullscreen === undefined ? null : { fullscreen }),
                ...(sheet === undefined ? null : { sheet }),
                ...(size === undefined ? null : { size }),
                ...(width === undefined ? null : { width }),
                ...(maxHeightRatio === undefined ? null : { maxHeightRatio }),
                ...(topPlacementDepth === undefined ? null : { topPlacementDepth }),
                ...(viewportMarginNumber !== undefined
                    ? { viewportMargin: viewportMarginNumber }
                    : viewportMarginHorizontal !== undefined || viewportMarginVertical !== undefined
                        ? { viewportMargin: { horizontal: viewportMarginHorizontal, vertical: viewportMarginVertical } }
                        : null),
            };
            const dimensions = resolveModalCardDimensions({ width: viewport.width, height: viewport.height }, normalizedOptions);
            // Native's measured host already consumes its safe area (and keyboard). Keep the sheet's
            // top bound in window coordinates without subtracting that area a second time.
            return sheet ? {
                ...dimensions,
                maxHeight: Math.min(
                    viewport.height,
                    resolveModalCardDimensions({ width: windowDimensions.width, height: windowDimensions.height }, normalizedOptions).maxHeight,
                ),
            } : dimensions;
        },
        [
            fullscreen,
            maxHeightRatio,
            sheet,
            size,
            topPlacementDepth,
            viewport.height,
            viewport.width,
            viewportMarginHorizontal,
            viewportMarginNumber,
            viewportMarginVertical,
            width,
            windowDimensions.height,
            windowDimensions.width,
        ],
    );
}
