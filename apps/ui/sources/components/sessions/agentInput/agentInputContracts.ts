import * as React from 'react';

import type {
    ComposerAttachmentDisplayV1,
    ComposerAttachmentPreviewV1} from '@happier-dev/protocol/plugins/contributions/composer-attachments';
import type {
    ComposerAttachmentViewV1} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import type {
    ComposerDecorationSetV1,
    ComposerInputLockSnapshotV1} from '@happier-dev/protocol/plugins/ui/composer';
import type {
    PluginUiRendererChainBindingV1,
} from '@happier-dev/protocol/plugins/contributions/ui/rendererChainBinding';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import type { StagePictureEdit } from '@/components/ui/media/stage/mediaStageItems';
import type { UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import type { ComposerEditorHistoryEffect } from '@/components/ui/forms/composerEditor/composerEditorTypes';
import type { AttachmentUploadSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';

import type { ActionListItem } from '@/components/ui/lists/ActionListSection';
import type { SelectionListHeightBehavior, SelectionListSelection, SelectionListStep } from '@/components/ui/selectionList';

import type { AgentInputChipPickerOption } from './components/AgentInputChipPickerTypes';
import type { AgentInputContentPopoverConfig } from './components/AgentInputContentPopover';
import type { AgentInputControlId } from './controls/agentInputControlTypes';

/**
 * An initiating press handed to the mounted composer's existing control owner. A chip whose
 * popover only the mounted composer can anchor (`toggleCollapsedPopover`) is named by its key.
 */
export type AgentInputControlIntent =
    | 'engine'
    | 'actionMenu'
    | 'promptLibrary'
    | 'dictate'
    | 'expression'
    /** Insert: the '@' value list at the caret, as typing '@' opens it. */
    | 'insertMention'
    | Readonly<{ chipPopover: string }>;

/** Admitted plugin status presentation; nodes stay opaque while their declared emphasis reaches the strip. */
export type AgentInputStatusRegion = Readonly<{
    node: React.ReactNode;
    emphasis?: 'quiet' | 'prominent';
}>;

export type AgentInputExtraActionChipRenderContext = Readonly<{
    chipStyle: (pressed: boolean) => any;
    showLabel: boolean;
    iconColor: string;
    textStyle: any;
    countTextStyle: any;
    chipAnchorRef?: React.RefObject<any>;
    /**
     * Full-width anchor for agent-input popovers (matches the overall composer width).
     * Useful for chip-triggered popovers (e.g. "Link file") that should size like the @ suggestions.
     */
    popoverAnchorRef: React.RefObject<any>;
    toggleCollapsedPopover?: (chipKey: string) => void;
}>;

/**
 * Where a composer picker hangs: its chip, the + button (a picker opened from outside the + menu, such
 * as a command), or `actionMenuRow`, the + menu row that opened it, as a submenu beside that menu.
 */
export type AgentInputPopoverAnchor = 'chip' | 'actionMenu' | 'actionMenuRow';

/**
 * Private bridge from an admitted extra chip to the incumbent overlay owner.
 * The callback is mounted only while that chip is the active collapsed
 * presentation; it owns no overlay state or renderer selection.
 */
export type AgentInputExtraActionChipCollapsedPopoverRenderContext = Readonly<{
    anchorRef: React.RefObject<any>;
    onRequestClose: () => void;
}>;

/**
 * Controls whether a chip's label is displayed in `auto` density mode.
 *
 * - `'always'` – label is always visible (selector chips like agent, machine, permission mode).
 * - `'auto-hide'` – label is hidden in auto mode because the icon is self-explanatory (attach, link file).
 */
export type ChipLabelPolicy = 'always' | 'auto-hide';

export type AgentInputAttachmentRowStatus = 'pending' | 'uploading' | 'uploaded' | 'error';

export type AgentInputAttachmentRowAvailability = 'ready' | 'unavailable' | 'invalid';

/**
 * An already-validated, scope-local decoration projection. AgentInput only
 * renders this presentation; the Composer target remains its lifecycle owner.
 */
export type AgentInputComposerDecoration = Readonly<{
    id: string;
    key: string;
    decorations: ComposerDecorationSetV1;
}>;

export type AgentInputComposerInputLock = ComposerInputLockSnapshotV1;

/**
 * Shared, UI-only facts for the one attachment-row projection. The row owns
 * chrome and removal; domain/transfer owners project their state into this
 * contract and remain responsible for mutations, bytes, and persistence.
 */
type AgentInputAttachmentRowItemBase = Readonly<{
    stageEdit?: StagePictureEdit;
    hasImageMarks?: boolean;
    key: string;
    /** Canonical tray identity, independent of the row's React presentation key. */
    attachmentId?: string;
    pastedText?: AgentInputPastedTextAttachment;
    attachmentType?: 'file' | 'folder';
    label: string;
    testID?: string;
    accessibilityLabel?: string;
    onPress?: (context?: Readonly<{ focusReturnRef: FocusReturnRef }>) => void;
    /**
     * The row owns the trigger/anchor lifecycle while a caller can compose an
     * incumbent popover at that exact attachment. This stays presentation-only:
     * no renderer, attachment state, or mutation authority moves into the row.
     */
    renderPreviewPopover?: (ctx: Readonly<{
        open: boolean;
        anchorRef: React.RefObject<any>;
        onRequestClose: () => void;
    }>) => React.ReactNode;
    onRemove?: () => void;
    removeAccessibilityLabel?: string;
    /** Stable host test hook for domain adapters that predate the unified row. */
    removeTestID?: string;
    status?: AgentInputAttachmentRowStatus;
    uploadProgress?: AgentInputAttachmentUploadProgress;
    error?: string;
    errorCode?: string;
    availability?: AgentInputAttachmentRowAvailability;
    /** Why the item cannot be read or used right now; said in its accessible name and tooltip, never as an alarm. */
    availabilityReason?: string;
}>;

/**
 * A compact host-rendered attachment fallback. Browser and Review own their
 * own domain state and handlers; plugin attachment fallback also lands here
 * whenever its current catalog/display renderer is unavailable.
 */
export type AgentInputAttachmentRowBadge = AgentInputAttachmentRowItemBase & Readonly<{
    kind: 'badge';
    icon?: (tint: string) => React.ReactNode;
    /** A quieter fact after the label ("19–24" after "SettingsModal.tsx"); spoken with it. */
    detail?: string;
}>;

/**
 * A host-resolved media preview. `preview` is already presentation-safe; the
 * row never reads, resolves, or infers a URI from opaque composer content.
 */
export type AgentInputAttachmentRowMedia = AgentInputAttachmentRowItemBase & Readonly<{
    kind: 'media';
    media: 'image' | 'video';
    /**
     * A host-owned thumbnail for opaque staged composer media. It deliberately
     * carries no filesystem path or URI through the attachment-row contract.
     */
    renderedPreview?: React.ReactNode;
    /** Incumbent transfer-domain media preview, retained for existing uploads. */
    preview?: AgentInputAttachmentPreview;
    /** The picture can hold transparency (the file classifier's `alphaCapable`); else read from label and preview type. */
    alphaCapable?: boolean;
}>;

/**
 * A composer mount already rendered by the incumbent PluginSurfaceHost path.
 * This component only places the result, so it cannot become another loader,
 * renderer, Host-API, or currentness owner.
 */
export type AgentInputAttachmentRowSurface = AgentInputAttachmentRowItemBase & Readonly<{
    kind: 'surface';
    /** The file the piece was cut from. */
    filePath?: string;
    sizing: 'compact' | 'content';
    renderedContent: React.ReactNode;
}>;

export type AgentInputStatusBadgeTone = 'neutral' | 'active' | 'paused' | 'warning' | 'complete';
export type AgentInputStatusBadgeEmphasis = 'quiet' | 'prominent';

/** One fact of a badge's line; the one that needs the person is drawn in the attention ink (lab S2 "2 need you"). */
export type AgentInputStatusBadgeLabelSegment = string | Readonly<{ text: string; attention: true }>;

export type AgentInputStatusBadge = Readonly<{
    key: string;
    label: string;
    /** The label as its facts, joined with " · ", when one of them needs the person; `label` stays its spoken name. */
    labelSegments?: readonly AgentInputStatusBadgeLabelSegment[];
    /** Required disclosure text remains fully visible instead of truncating on phones. */
    labelNumberOfLines?: number;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    /**
     * Set by badges that toggle a companion surface (e.g. a composer banner) so assistive tech can
     * announce the collapsed/expanded state without the label having to spell out the action.
     */
    accessibilityState?: Readonly<{ expanded: boolean }>;
    tone?: AgentInputStatusBadgeTone;
    emphasis?: AgentInputStatusBadgeEmphasis;
    /**
     * `withStatus`: a work item (goal, workflow, todo) that stands on the left beside the Session's status, as in
     * 0.2; the right cluster keeps the gauges and limits. Default: the right cluster.
     */
    placement?: 'withStatus';
    icon?: (tint: string) => React.ReactNode;
    onPress?: () => void;
    /** A trailing × in the caret slot (the shared item's dismiss action): its name and tooltip, and what it does. */
    dismiss?: Readonly<{ label: string; onPress: () => void }>;
    renderPopover?: (ctx: Readonly<{
        open: boolean;
        anchorRef: React.RefObject<any>;
        /** The status row itself: a surface that rises from the row takes its width and edge from it. */
        rowRef?: React.RefObject<any>;
        onRequestClose: () => void;
    }>) => React.ReactNode;
}>;

type AgentInputCollapsedOptionsPopoverBase = Readonly<{
    title: string;
    label?: string | null;
    /** Optional menu-row name when its visible fallback label is not descriptive enough. */
    accessibilityLabel?: string;
    icon?: (tint: string) => React.ReactNode;
    /** A host projection can retain the control chrome while it is unavailable. */
    disabled?: boolean;
    /** Rechecks mount/session currentness immediately before overflow opens. */
    isEnabled?: () => boolean;
    selectedOptionId?: string | null;
    /** List presentation with several choices at once: rows toggle and the overflow stays open. */
    selection?: SelectionListSelection;
    /**
     * Returning `false` means the selection was not applied — a Composer
     * transaction conflict or a non-editable draft — so the overflow stays open
     * and the interaction is retained instead of closing as if it succeeded.
     */
    onSelect: (id: string) => void | boolean;
    applyLabel?: string;
    railWidth?: number;
    railMaxWidth?: number | `${number}%`;
    maxHeightCap?: number;
    maxWidthCap?: number;
    heightBehavior?: SelectionListHeightBehavior;
}>;

export type AgentInputCollapsedOptionsPopover =
    | (AgentInputCollapsedOptionsPopoverBase & Readonly<{
        presentation?: 'picker';
        options: ReadonlyArray<AgentInputChipPickerOption>;
        rootStep?: undefined;
        buildRootStep?: never;
    }>)
    | (AgentInputCollapsedOptionsPopoverBase & Readonly<{
        presentation: 'list';
        onOpen?: () => void;
        /** The step the list opens at, with the way back to its root. */
        openAt?: SelectionListStep;
        options?: undefined;
    }> & (
        | Readonly<{ rootStep: SelectionListStep; buildRootStep?: never }>
        | Readonly<{ rootStep?: never; buildRootStep: () => SelectionListStep }>
    ));

export function hasAgentInputCollapsedOptionsPopoverContent(
    popover: AgentInputCollapsedOptionsPopover,
): boolean {
    if (popover.presentation === 'list') {
        return popover.rootStep !== undefined || typeof popover.buildRootStep === 'function';
    }

    return Array.isArray(popover.options) && popover.options.length > 0;
}

export type AgentInputExtraActionChip = Readonly<{
    key: string;
    /** Commands reuse this control's operation while its composer is presented and editable. */
    keyboardShortcutHandlers?: import('@/keyboard/runtime').KeyboardShortcutHandlers;
    /** Publish this chip's existing popover through the mounted current-context command owner. */
    currentUiContextCommandScope?: string;
    /** The owning form's missing requirement, presented at the control that can satisfy it. */
    requirement?: Readonly<{ code: string; fieldPath: string }> | null;
    placement?: import('./controls/agentInputControlTypes').AgentInputControlPlacement;
    /** What the customizer's preview cannot read from the row: the chip's own mark, or that `render` draws nothing now. */
    composerPreview?: (tint: string) => Readonly<{ mark?: React.ReactNode; absent?: boolean }>;
    /**
     * Signals that the reader is reaching for this control, through either the
     * visible chip or the collapsed action menu.
     */
    onIntent?: () => void;
    /** Data revision for render/popover closures retained by presentation owners. */
    stabilityKey?: string | number | boolean | null;
    controlId?: AgentInputControlId;
    /**
     * Determines whether the label should be shown in auto chip density mode.
     * Defaults to `'always'` when not specified.
     */
    labelPolicy?: ChipLabelPolicy;
    collapsedAction?: (ctx: Readonly<{
        tint: string;
        dismiss: () => void;
        blurInput: () => void;
        /** Opens this chip's existing collapsed-overlay slot. */
        openCollapsedPopover: (chipKey: string) => void;
        /**
         * The action menu's own anchor. An item that opens a native dialog
         * passes it through so dismissal restores focus to the trigger the
         * user actually pressed instead of dropping it to the document.
         */
        focusReturnRef?: FocusReturnRef;
    }>) => ActionListItem | ReadonlyArray<ActionListItem>;
    collapsedOptionsPopover?: AgentInputCollapsedOptionsPopover;
    collapsedContentPopover?: Readonly<{
        title: string;
        /** An editor opens only when deliberately activated and stays open while hovering other rows. */
        openOnHover?: false;
        label?: string | null;
        /**
         * The value alone ("ChatGPT · Work"), for a field select or a + menu row that names its field apart from it;
         * `label` keeps the chip's whole phrase ("Runs through ChatGPT · Work"). Absent: they read `label`.
         */
        fieldValue?: string;
        /** Optional menu-row name when its visible fallback label is not descriptive enough. */
        accessibilityLabel?: string;
        icon?: (tint: string) => React.ReactNode;
        /** A host projection can retain the control chrome while it is unavailable. */
        disabled?: boolean;
        /** Rechecks mount/session currentness immediately before overflow opens. */
        isEnabled?: () => boolean;
        renderContent: AgentInputContentPopoverConfig['renderContent'];
        header?: AgentInputContentPopoverConfig['header'];
        boundaryRef?: React.RefObject<any> | null;
        maxHeightCap?: number;
        maxWidthCap?: number;
        scrollEnabled?: AgentInputContentPopoverConfig['scrollEnabled'];
        keyboardShouldPersistTaps?: AgentInputContentPopoverConfig['keyboardShouldPersistTaps'];
        edgeFades?: AgentInputContentPopoverConfig['edgeFades'];
        edgeIndicators?: AgentInputContentPopoverConfig['edgeIndicators'];
        initialVisibility?: AgentInputContentPopoverConfig['initialVisibility'];
    }>;
    /**
     * Private dynamic counterpart to the static collapsed popover descriptors.
     * It reuses the incumbent overlay/anchor lifecycle without lifting state
     * into AgentInput or introducing a second overlay owner.
     */
    renderCollapsedPopover?: (
        ctx: AgentInputExtraActionChipCollapsedPopoverRenderContext,
    ) => React.ReactNode;
    render: (ctx: AgentInputExtraActionChipRenderContext) => React.ReactNode;
}>;

export type AgentInputAttachmentPreview =
    | Readonly<{ kind: 'image'; uri: string; mimeType?: string }>
    | Readonly<{ kind: 'video'; source: UseFilePreviewSourceInput }>;

export type AgentInputAttachmentUploadProgress = Readonly<{
    uploadedBytes: number;
    totalBytes: number;
}>;

type PreparedPastedTextEdit = Readonly<{ replacementId?: string; history: ComposerEditorHistoryEffect }>;

/** Device-local text stays with its attachment source and is read when an editor opens. */
export type AgentInputPastedTextAttachment = Readonly<{
    name: string;
    number: number;
    bytes: number;
    readText: () => Promise<string>;
    prepareEdit?: (replacement?: Extract<AttachmentUploadSource, { kind: 'web' | 'memory' }>) => PreparedPastedTextEdit | null;
}>;

export type AgentInputAttachment = Readonly<{
    stageEdit?: StagePictureEdit;
    hasImageMarks?: boolean;
    key: string;
    label: string;
    pastedText?: AgentInputPastedTextAttachment;
    attachmentType?: 'file' | 'folder';
    status?: 'pending' | 'uploading' | 'uploaded' | 'error';
    preview?: AgentInputAttachmentPreview;
    uploadProgress?: AgentInputAttachmentUploadProgress;
    error?: string;
    errorCode?: string;
    onRemove?: () => void;
    removeAccessibilityLabel?: string;
}>;

/** The one presentational input model for `AgentInputAttachmentsRow`. */
export type AgentInputAttachmentsRowItem =
    | AgentInputAttachmentRowBadge
    | AgentInputAttachmentRowMedia
    | AgentInputAttachmentRowSurface;

function createAgentInputAttachmentRowItemBase(
    attachment: AgentInputAttachment,
): Omit<AgentInputAttachmentRowBadge, 'kind' | 'icon'> {
    return {
        key: attachment.key,
        attachmentId: attachment.key,
        ...(attachment.attachmentType ? { attachmentType: attachment.attachmentType } : {}),
        label: attachment.label,
        ...(attachment.pastedText === undefined ? {} : { pastedText: attachment.pastedText }),
        ...(attachment.stageEdit ? { stageEdit: attachment.stageEdit } : {}),
        ...(attachment.hasImageMarks ? { hasImageMarks: true } : {}),
        ...(attachment.status === undefined ? {} : { status: attachment.status }),
        ...(attachment.uploadProgress === undefined ? {} : { uploadProgress: attachment.uploadProgress }),
        ...(attachment.error === undefined ? {} : { error: attachment.error }),
        ...(attachment.errorCode === undefined ? {} : { errorCode: attachment.errorCode }),
        ...(attachment.onRemove === undefined ? {} : { onRemove: attachment.onRemove }),
        ...(attachment.removeAccessibilityLabel === undefined ? {} : { removeAccessibilityLabel: attachment.removeAccessibilityLabel }),
        ...(attachment.onRemove === undefined ? {} : { removeTestID: `agent-input-attachment-remove:${attachment.key}` }),
    };
}

/**
 * Adapts the incumbent transfer-domain model into the one row model. This is
 * deliberately one-way: transfer state remains owned by its existing draft and
 * upload controllers, while the row only receives immutable render facts.
 */
export function projectAgentInputAttachmentRowItem(
    attachment: AgentInputAttachment,
): AgentInputAttachmentsRowItem {
    const base = createAgentInputAttachmentRowItemBase(attachment);
    if (attachment.preview?.kind === 'image' && attachment.preview.uri.trim().length > 0) {
        return {
            ...base,
            kind: 'media',
            media: 'image',
            preview: attachment.preview,
        };
    }
    if (attachment.preview?.kind === 'video') {
        return { ...base, kind: 'media', media: 'video', preview: attachment.preview };
    }
    return { ...base, kind: 'badge' };
}

/**
 * The only caller-side merge from existing domain adapters into the one row
 * input. `AgentInput` receives this completed projection rather than retaining
 * a second `attachments` prop or choosing a cross-domain order itself.
 */
export function projectAgentInputAttachmentRowItems(input: Readonly<{
    items?: readonly AgentInputAttachmentsRowItem[];
    transferAttachments?: readonly AgentInputAttachment[];
}>): readonly AgentInputAttachmentsRowItem[] {
    const items = input.items ?? [];
    const transferAttachments = input.transferAttachments ?? [];
    if (transferAttachments.length === 0) return items;
    return [
        ...items,
        ...transferAttachments.map(projectAgentInputAttachmentRowItem),
    ];
}

/**
 * "Image #N" for the tray's pictures, keyed by item id and derived from tray order on every read
 * (CIR-I02: never stored). The tray's corner badge and the composer's chip label read this one map.
 */
export function readAgentInputImageNumbers(items: readonly AgentInputAttachmentsRowItem[]): ReadonlyMap<string, number> {
    const numbers = new Map<string, number>();
    for (const item of items) {
        if (item.kind === 'media' && item.media === 'image' && item.attachmentId !== undefined && !numbers.has(item.attachmentId)) {
            numbers.set(item.attachmentId, numbers.size + 1);
        }
    }
    return numbers;
}

export type ComposerAttachmentCatalogRowDescriptor = Readonly<{
    /** The exact admitted attachment definition this static display belongs to. */
    identity: ComposerAttachmentViewV1['attachment'];
    /** The exact live contribution occurrence consumed by composer surface mounts. */
    occurrenceId: string;
    picker?: PluginUiRendererChainBindingV1;
    display?: ComposerAttachmentDisplayV1;
    preview?: ComposerAttachmentPreviewV1;
}>;

export type ComposerAttachmentRowSurfacePresentation = Readonly<{
    sizing: 'compact' | 'content';
    /** The existing renderer host has already produced this mount result. */
    renderedContent: React.ReactNode;
}>;

/**
 * Host presentation facts for one opaque staged-media attachment. The media
 * bytes, temporary preview source, and release lifecycle remain with the
 * incumbent SessionMedia/transfer owners.
 */
export type ComposerAttachmentRowMediaPresentation = Readonly<{
    media: 'image' | 'video';
    renderedPreview: React.ReactNode;
    alphaCapable?: boolean;
    onPress?: () => void;
}>;

function isSameComposerAttachmentDefinition(
    left: ComposerAttachmentViewV1['attachment'],
    right: ComposerAttachmentViewV1['attachment'],
): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

function createComposerAttachmentFallbackBadge(input: Readonly<{
    attachment: ComposerAttachmentViewV1;
    onPress?: () => void;
    renderPreviewPopover?: AgentInputAttachmentRowBadge['renderPreviewPopover'];
    onRemove?: () => void;
    testID?: string;
    accessibilityLabel?: string;
    removeAccessibilityLabel?: string;
}>): AgentInputAttachmentRowBadge {
    return {
        kind: 'badge',
        key: input.attachment.instanceId,
        attachmentId: input.attachment.instanceId,
        label: input.attachment.presentation.label,
        availability: input.attachment.availability.status,
        ...(input.attachment.availability.status !== 'ready' && input.attachment.availability.reason
            ? { availabilityReason: input.attachment.availability.reason } : {}),
        ...(input.onPress === undefined ? {} : { onPress: input.onPress }),
        ...(input.renderPreviewPopover === undefined ? {} : { renderPreviewPopover: input.renderPreviewPopover }),
        ...(input.onRemove === undefined ? {} : { onRemove: input.onRemove }),
        ...(input.testID === undefined ? {} : { testID: input.testID }),
        ...(input.accessibilityLabel === undefined ? {} : { accessibilityLabel: input.accessibilityLabel }),
        ...(input.removeAccessibilityLabel === undefined ? {} : { removeAccessibilityLabel: input.removeAccessibilityLabel }),
    };
}

/**
 * Projects a current plugin attachment view only when its catalog display is
 * for that exact qualified definition. Draft records may carry only an opaque
 * staged-media handle; unavailable or unsupported presentation remains a
 * removable host badge.
 */
export function projectComposerAttachmentRowItem(input: Readonly<{
    attachment: ComposerAttachmentViewV1;
    catalog: ComposerAttachmentCatalogRowDescriptor | null;
    media?: ComposerAttachmentRowMediaPresentation;
    surface?: ComposerAttachmentRowSurfacePresentation;
    onPress?: () => void;
    renderPreviewPopover?: AgentInputAttachmentRowBadge['renderPreviewPopover'];
    onRemove?: () => void;
    testID?: string;
    accessibilityLabel?: string;
    removeAccessibilityLabel?: string;
}>): AgentInputAttachmentsRowItem {
    const exactCatalog = input.catalog !== null
        && isSameComposerAttachmentDefinition(input.attachment.attachment, input.catalog.identity)
        ? input.catalog
        : null;
    const display = exactCatalog?.display;
    const preview = exactCatalog?.preview;
    const media = display?.kind === 'media' && input.media?.media === display.media
        ? input.media
        : undefined;
    const hostPreviewOnPress = preview?.kind === 'host'
        && media !== undefined
        && preview.presentation === media.media
        ? media.onPress
        : undefined;
    const rowInteraction = preview?.kind === 'host'
        ? {
            ...(hostPreviewOnPress === undefined ? {} : { onPress: hostPreviewOnPress }),
        }
        : {
            ...(input.onPress === undefined ? {} : { onPress: input.onPress }),
            ...(input.renderPreviewPopover === undefined ? {} : { renderPreviewPopover: input.renderPreviewPopover }),
        };
    const fallback = () => createComposerAttachmentFallbackBadge({
        attachment: input.attachment,
        ...rowInteraction,
        ...(input.onRemove === undefined ? {} : { onRemove: input.onRemove }),
        ...(input.testID === undefined ? {} : { testID: input.testID }),
        ...(input.accessibilityLabel === undefined ? {} : { accessibilityLabel: input.accessibilityLabel }),
        ...(input.removeAccessibilityLabel === undefined ? {} : { removeAccessibilityLabel: input.removeAccessibilityLabel }),
    });
    if (input.attachment.availability.status !== 'ready') return fallback();

    if (media !== undefined) {
        return {
            kind: 'media',
            key: input.attachment.instanceId,
            attachmentId: input.attachment.instanceId,
            label: input.attachment.presentation.label,
            media: media.media,
            renderedPreview: media.renderedPreview,
            ...(media.alphaCapable === undefined ? {} : { alphaCapable: media.alphaCapable }),
            availability: 'ready',
            ...rowInteraction,
            ...(input.onRemove === undefined ? {} : { onRemove: input.onRemove }),
            ...(input.testID === undefined ? {} : { testID: input.testID }),
            ...(input.accessibilityLabel === undefined ? {} : { accessibilityLabel: input.accessibilityLabel }),
            ...(input.removeAccessibilityLabel === undefined ? {} : { removeAccessibilityLabel: input.removeAccessibilityLabel }),
        };
    }

    if (display?.kind === 'surface' && input.surface?.sizing === display.sizing) {
        return {
            kind: 'surface',
            key: input.attachment.instanceId,
            attachmentId: input.attachment.instanceId,
            label: input.attachment.presentation.label,
            ...(input.attachment.presentation.openFile ? { filePath: input.attachment.presentation.openFile.path } : {}),
            sizing: display.sizing,
            renderedContent: input.surface.renderedContent,
            ...rowInteraction,
            ...(input.onRemove === undefined ? {} : { onRemove: input.onRemove }),
            ...(input.testID === undefined ? {} : { testID: input.testID }),
            ...(input.accessibilityLabel === undefined ? {} : { accessibilityLabel: input.accessibilityLabel }),
            ...(input.removeAccessibilityLabel === undefined ? {} : { removeAccessibilityLabel: input.removeAccessibilityLabel }),
        };
    }

    return fallback();
}

/**
 * Browser/Review action sources expose independent controls and optional
 * attachment-row presentation through this local UI-only model.
 */
export type AgentInputExtraActionPresentation = Readonly<{
    actionChip: AgentInputExtraActionChip;
    attachmentRowItem?: AgentInputAttachmentsRowItem;
}>;
