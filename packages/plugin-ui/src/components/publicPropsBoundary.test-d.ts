import type { ButtonProps, IconButtonProps } from './Button.js';
import { usePluginUiFocusTarget } from '../index.js';
import type {
  CollectionProps, CollectionAnatomy, CollectionSingleChoice, ListSingleChoiceCapabilityProps, DetailsPaneProps, StepProps, TabsProps, TabsItemProps,
  PluginTranslationValues, PluginUiFocusTarget,
  CollectionVirtualizer, CollectionVirtualizerHandle, CollectionVirtualizerRequest, CollectionHeaderSlots, CollectionSort,
  HappierCollectionRowRole,
} from '../index.js';
import type { FormProps, SelectProps, TextFieldProps, TextSelection } from './Form.js';
import type { ActionInputOptionValue } from '@happier-dev/plugin-sdk/actions';
import type { HeadingProps, MetadataEntry } from './Foundation.js';
import type { LayoutChangeEvent, RowProps, ScreenProps, ScrollAreaProps, StackProps } from './Layout.js';
import type {
  ItemGroupProps,
  ItemProps,
  ListMultiSelectionCapabilityProps,
  ListProps,
  ListSearchProps,
  ListSectionProps,
  ListSelectionProps,
} from './List.js';
import type { MenuGroup, MenuRadioGroup } from './Overlay.js';
import type { PageHeaderProps } from './PageHeader.js';
import type { EmptyStateProps, StateProps } from './State.js';
import type { PluginUiResourceSnapshot } from '../hostApi/resourceStore.js';
import type { SelectionTilesOption, SelectionTilesProps } from './SelectionTiles.js';
import type { StatusProps } from './Status.js';
import type { TextProps } from './Text.js';
import type { DiffViewerProps } from './Content.js';
import type { DragSourceProps, DropTargetProps } from './EntityDragDrop.js';
import type { InlineCodeProps } from './InlineCode.js';
import type { ReactNode } from 'react';

type Assert<Condition extends true> = Condition;

type _SourceDoesNotExposeHostAuthority = Assert<
  Extract<keyof DragSourceProps, 'scope' | 'occurrenceId' | 'item' | 'runtime' | 'isCurrent'> extends never ? true : false
>;
type _TargetDoesNotExposeActionExecution = Assert<
  Extract<keyof DropTargetProps, 'scope' | 'acceptedKinds' | 'actions' | 'resolve' | 'execute' | 'runtime'> extends never ? true : false
>;

type _PrivateSteppedIconAdapterIsNotPublic = Assert<
  Extract<keyof typeof import('../index.js'), 'PluginUiIconGlyph'> extends never ? true : false
>;

type IsEqual<Left, Right> = (
  <T>() => T extends Left ? 1 : 2
) extends (
  <T>() => T extends Right ? 1 : 2
) ? true : false;

type _AuthorCollectionKeysAreCurated = Assert<IsEqual<keyof CollectionProps<unknown>,
  | 'model' | 'anatomy' | 'accessibilityLabel' | 'title' | 'titleKind' | 'presentation' | 'flow' | 'boardLayout' | 'detail' | 'detailOpenIntent' | 'renderDetail' | 'detailHeader' | 'useDetailHeader' | 'detailBackLabel'
  | 'minListWidth' | 'minDetailWidth' | 'preferredListRatio' | 'minCardWidth' | 'narrowGrid' | 'groupAction' | 'collapsedGroups'
  | 'groupGapPx' // A plugin can distribute its fitted preview's remaining height between titled groups.
  | 'withinSection' // A plugin's list can be the body of its own titled section.
  | 'scroll' | 'virtualizer' | 'loading' | 'loadingRows' | 'useRowActions' | 'rowActionsAtRest' | 'useRowItem' | 'selection' | 'pageRoot' | 'pageColumn' | 'search' | 'create' | 'empty' | 'afterRows' | 'header' | 'headerInset' | 'headerPlacement' | 'footer'
  | 'windowStatement' | 'testID' | 'listTestID' | 'detailTestID'
  | 'sort' | 'tableCells' | 'tableColumnSizing' | 'summaryRows' | 'sheetAfter' | 'labels'
  | 'listWidthPx' | 'onListWidthChange' | 'onListWidthCommit' | 'onListWidthReset' | 'resizeKey'
  | 'columns' | 'onColumnsFit' | 'hideListColumnHeader'
>>;
type _AuthorCollectionAnatomyKeysAreCurated = Assert<IsEqual<keyof CollectionAnatomy<unknown>,
  | 'card' | 'rowRole' | 'kindLabel' | 'destination' | 'wrapItem' | 'glyph' | 'loadingGlyph' | 'glyphPicture' | 'glyphBadge' | 'title' | 'listTitle' | 'titleIdentifier' | 'titleLead' | 'titleTruncates' | 'titleQuiet' | 'titleSuffix' | 'titleSuffixOnTitleLine' | 'titleControls' | 'titleControlsOnTitleLine' | 'leadingControl' | 'needsYou' | 'where' | 'byline' | 'bylineHasControls' | 'bylineLead'
  | 'titlePending' | 'reason' | 'listFact' | 'listDetail' | 'signal'
  | 'agent' | 'age' | 'titleMeta' | 'titleMetaAlign' | 'titleMetaCaption'
  | 'fields' | 'peek' | 'preview' | 'previewAspectRatio' | 'description' | 'descriptionLines' | 'action' | 'actionContentEndInset' | 'accessibilityLabel' | 'accessibilityHint'
  | 'testID' | 'titleMinWidth' | 'columnsOverflow' | 'tableRowHeight' | 'titleCell' | 'columnTitles' | 'titleSubtitle'
>>;
type _AuthorCollectionRowRoleIsPublic = Assert<IsEqual<
  NonNullable<CollectionAnatomy<unknown>['rowRole']>, HappierCollectionRowRole
>>;
type _VirtualizerDoesNotOwnSelectionOrNativeRefs = Assert<IsEqual<keyof CollectionVirtualizer, 'render'>>;
type _VirtualizerHandleOnlyPositions = Assert<IsEqual<keyof CollectionVirtualizerHandle, 'revealReady' | 'reveal' | 'scrollToOffset' | 'scrollToEnd' | 'resolvePageTarget'>>;
type _VirtualizerRequestHasNoNativeRefOrSelectionWriter = Assert<
  Extract<keyof CollectionVirtualizerRequest<unknown>, 'ref' | 'setSelection' | 'setFocus' | 'store'> extends never ? true : false
>;
// A header render receives exactly the Collection's own controls to place in its row (today: the search).
type _CollectionHeaderRenderReceivesItsSlots = Assert<IsEqual<
  Parameters<Extract<NonNullable<CollectionProps<unknown>['header']>, (slots: never) => unknown>>[0],
  CollectionHeaderSlots
>>;
type _CollectionHeaderSlotsAreCurated = Assert<IsEqual<keyof CollectionHeaderSlots, 'title' | 'search' | 'selection' | 'pageActions'>>;
type _CollectionSortKeysAreCurated = Assert<IsEqual<keyof CollectionSort, 'key' | 'direction' | 'orders' | 'orderColumns' | 'onChange'>>;
type _CollectionNamedOrdersStayPortable = Assert<IsEqual<CollectionSort['orders'], readonly Readonly<{ key: string; label: string }>[] | undefined>>;
type _CollectionVirtualizerIsPublic = Assert<IsEqual<CollectionProps<unknown>['virtualizer'], CollectionVirtualizer | undefined>>;
type _VirtualizedListConsumesSameAdapter = Assert<IsEqual<Extract<ListProps<unknown>, { items: readonly unknown[] }>['virtualizer'], CollectionVirtualizer | undefined>>;
type _AuthorDetailsPaneKeysAreCurated = Assert<IsEqual<keyof DetailsPaneProps,
  'open' | 'title' | 'subtitle' | 'breadcrumb' | 'leading' | 'subtitleLeading' | 'subtitleAttention' | 'titlePresentation' | 'actions' | 'onClose' | 'children' | 'footer' | 'testID'
>>;
type _AuthorStepKeysAreCurated = Assert<IsEqual<keyof StepProps,
  'marker' | 'title' | 'titleKey' | 'trailing' | 'onPress' | 'children' | 'testID'
>>;
type _AuthorTabsKeysAreCurated = Assert<IsEqual<keyof TabsProps,
  'value' | 'onValueChange' | 'ariaLabel' | 'testID' | 'tabList' | 'layout' | 'sharedPanel' | 'labels' | 'lead' | 'children' | 'presentation' | 'pageKind' | 'companionInput'
>>;
type _AuthorCollectionComponentUsesCuratedProps = Assert<IsEqual<
  Parameters<typeof import('../index.public.js').Collection<unknown>>[0], CollectionProps<unknown>
>>;
type _HostCollectionIsNotAnAuthorExport = Assert<
  Extract<keyof typeof import('../index.public.js'), 'HostCollection' | 'HostCollectionProps'> extends never ? true : false
>;
type _AuthorPageTabsAddOnlyTheirPresentationFact = Assert<IsEqual<
  Exclude<keyof Extract<TabsProps, { presentation: 'page' }>, keyof TabsProps>, 'phonePresented'
>>;
type _AuthorTabsItemKeysAreCurated = Assert<IsEqual<keyof TabsItemProps,
  'value' | 'title' | 'icon' | 'glyph' | 'phonePlacement' | 'badge' | 'reserveBadge' | 'badgeTone' | 'marker' | 'disabled' | 'retention' | 'children' | 'kind' | 'companion'
>>;

type _AuthorFormFieldDoesNotExposeHostOptionSources = Assert<
  Extract<
    keyof FormProps['hints']['fields'][number],
    'optionsSourceId' | 'connectedAccountOptions'
  > extends never ? true : false
>;

type _AuthorFocusTargetIsOpaque = Assert<IsEqual<keyof PluginUiFocusTarget, 'focus'>>;
type _AuthorFocusTargetHookIsPublic = Assert<IsEqual<typeof usePluginUiFocusTarget, () => PluginUiFocusTarget>>;
type _AuthorTextInterpolationValuesArePublic = Assert<IsEqual<
  TextProps['values'],
  PluginTranslationValues | undefined
>>;

// `fill` + `leadingContent`: a panel's one scroller is the diff itself (QB-55/81), so the content above it scrolls inside.
type _AuthorDiffViewerKeysStayReadOnlyAndCurated = Assert<IsEqual<keyof DiffViewerProps,
  | 'unifiedDiff'
  | 'filePath'
  | 'label'
  | 'testID'
  | 'fill'
  | 'leadingContent'
>>;

type _AuthorButtonFocusTarget = Assert<IsEqual<ButtonProps['focusTarget'], PluginUiFocusTarget | undefined>>;
type _AuthorIconButtonFocusTarget = Assert<IsEqual<IconButtonProps['focusTarget'], PluginUiFocusTarget | undefined>>;
// A dense layout's action (peek, card, detail header) asks for the desktop control height; the touch floor still holds.
type _AuthorButtonSize = Assert<IsEqual<ButtonProps['size'], 'normal' | 'small' | undefined>>;

type _UnnamedIconOnlyButtonIsRejected = Assert<(
  Readonly<{ icon: string; onPress: () => void }> extends ButtonProps ? false : true
)>;
type _NamedIconOnlyButtonIsAccepted = Assert<(
  Readonly<{ icon: string; accessibilityLabel: string; onPress: () => void }> extends ButtonProps ? true : false
)>;
type _VisibleTitleButtonMayUseItsTitleAsTheAccessibleName = Assert<(
  Readonly<{ title: string; icon: string; onPress: () => void }> extends ButtonProps ? true : false
)>;
type _AuthorTextFieldFocusTarget = Assert<IsEqual<TextFieldProps['focusTarget'], PluginUiFocusTarget | undefined>>;
// Form fields, configuration rows, in-place document editing and the search of a page's own list share TextField.
type _AuthorTextFieldPresentation = Assert<IsEqual<TextFieldProps['presentation'], 'form' | 'field' | 'document' | 'search' | undefined>>;
type _AuthorTextFieldKind = Assert<IsEqual<TextFieldProps['kind'], 'text' | 'integer' | 'decimal' | undefined>>;
type _AuthorSelectFocusTarget = Assert<IsEqual<SelectProps['focusTarget'], PluginUiFocusTarget | undefined>>;
// A narrow toolbar's segmented Select shows icons alone; one author switch, not a size or a label mode.
type _AuthorSelectCompact = Assert<IsEqual<SelectProps['compact'], boolean | undefined>>;
type _AuthorHeadingFocusTarget = Assert<IsEqual<HeadingProps['focusTarget'], PluginUiFocusTarget | undefined>>;
type _AuthorStatusFocusTarget = Assert<IsEqual<StatusProps['focusTarget'], PluginUiFocusTarget | undefined>>;
type _AuthorScreenFocusTarget = Assert<IsEqual<ScreenProps['focusTarget'], PluginUiFocusTarget | undefined>>;
type _AuthorStackFocusTarget = Assert<IsEqual<StackProps['focusTarget'], PluginUiFocusTarget | undefined>>;
type _AuthorRowFocusTarget = Assert<IsEqual<RowProps['focusTarget'], PluginUiFocusTarget | undefined>>;

const authorFocusTarget: PluginUiFocusTarget = {
  focus: () => false,
};

const leakedPhysicalFocusTarget: PluginUiFocusTarget = {
  focus: () => false,
  // @ts-expect-error A plugin target never exposes a node, ref, host, or currentness capability.
  presentationHost: undefined,
};

type _AuthorFormHintKeysAreCurated = Assert<IsEqual<keyof FormProps['hints'],
  | 'title'
  | 'description'
  | 'submitLabel'
  | 'fields'
>>;

type _AuthorFormFieldKeysAreCurated = Assert<IsEqual<keyof FormProps['hints']['fields'][number],
  | 'path'
  | 'title'
  | 'prompt'
  | 'description'
  | 'placeholder'
  | 'defaultValue'
  | 'unit'
  | 'unsetLabel'
  | 'role'
  | 'widget'
  | 'inputType'
  | 'createNew'
  | 'contextMode'
  | 'required'
  | 'requireExplicitSelection'
  | 'listSeparator'
  | 'maxSelections'
  | 'options'
  | 'optionsDraftDependencies'
  | 'visibleWhen'
  | 'visibleWhenContextSlot'
  | 'requiredWhen'
  | 'disabledWhen'
>>;

type _AuthorSelectOptionValuesUseCanonicalActionValues = Assert<IsEqual<
  SelectProps['value'],
  ActionInputOptionValue | readonly ActionInputOptionValue[] | undefined
>>;

type _AuthorItemPropKeysAreCurated = Assert<IsEqual<keyof ItemProps,
  | 'rowRole'
  | 'children'
  | 'title'
  | 'subtitle'
  | 'detail'
  | 'identifier'
  | 'titleNumberOfLines'
  | 'titleEllipsizeMode'
  | 'subtitleNumberOfLines'
  | 'detailNumberOfLines'
  | 'icon'
  | 'accessory'
  | 'showChevron'
  | 'accessoryWraps'
  | 'accessoryBelow'
  | 'fieldAccessory'
  | 'fieldAccessorySiblingPx'
  | 'accessoryOutsidePressable'
  | 'contentBesidePressable'
  | 'tone'
  | 'detailTone'
  | 'onPress'
  | 'disabled'
  | 'busy'
  | 'selected'
  | 'expanded'
  | 'expandedContent'
  | 'accessibilityRole'
  | 'accessibilityExpanded'
  | 'accessibilityPositionInSet'
  | 'accessibilitySetSize'
  | 'density'
  | 'showDivider'
  | 'accessibilityLabel'
  | 'accessibilityLabelKey'
  | 'accessibilityHint'
  | 'accessibilityHintKey'
  | 'testID'
  | 'style'
  | 'secondaryActions'
  | 'secondaryActionAccessibilityLabel'
  | 'secondaryActionsSheet'
  | 'onSecondaryAction'
>>;

type _AuthorListSectionPropKeysAreCurated = Assert<IsEqual<keyof ListSectionProps,
  | 'children'
  | 'title'
  | 'testID'
  | 'style'
  | 'count'
  | 'titleRole'
>>;

type _AuthorListSelectionRetainsOpaqueHiddenKeys = Assert<IsEqual<
  ListMultiSelectionCapabilityProps['retainedSelectionKeys'],
  readonly string[] | undefined
>>;

// A section description is localized text (string or key) or rich content around an InlineCode.
type _AuthorItemGroupDescriptionAdmitsRichContent = Assert<IsEqual<ItemGroupProps['description'], ReactNode | undefined>>;
type _AuthorItemGroupDescriptionKeyStaysText = Assert<IsEqual<ItemGroupProps['descriptionKey'], string | undefined>>;
// The inline code chip takes only its code: face, inks and inset are the host's.
type _AuthorInlineCodePropKeysAreCurated = Assert<IsEqual<keyof InlineCodeProps, 'children' | 'testID'>>;

type _AuthorItemGroupPropKeysAreCurated = Assert<IsEqual<keyof ItemGroupProps,
  | 'children'
  | 'title'
  | 'titleKey'
  | 'count'
  | 'description'
  | 'descriptionKey'
  | 'action'
  | 'actionLayout'
  | 'surface'
  | 'accessibilityRole'
  | 'accessibilityLabel'
  | 'accessibilityLabelKey'
  | 'testID'
  | 'style'
>>;

// The page header exposes the page anatomy only; navigation chrome (back, title
// suppression, the content column) stays host-supplied.
type _AuthorPageHeaderPropKeysAreCurated = Assert<IsEqual<keyof PageHeaderProps,
  | 'title'
  | 'actionsLayout'
  | 'titlePresentation'
  | 'titleKey'
  | 'description'
  | 'descriptionKey'
  | 'leading'
  | 'details'
  | 'detailsPlacement'
  | 'compactPresentation'
  | 'meta'
  | 'count'
  | 'countPending'
  | 'actions'
  | 'focusTarget'
  | 'testID'
>>;

type _AuthorEmptyStatePropKeysAreCurated = Assert<IsEqual<keyof EmptyStateProps,
  | 'title'
  | 'titleKey'
  | 'description'
  | 'descriptionKey'
  | 'action'
  | 'layout'
  | 'icon'
  | 'variant'
  | 'actionUnavailableReason'
  | 'actionUnavailableReasonKey'
  // The container step (pane · details · page · phone) of the shared state composition (pane-states lab 0).
  | 'size'
  // The quiet second way forward (agents-plugin-tabs lane, slice 1a).
  | 'secondaryAction'
  // The Daybreak scene in the mark slot (widgets plan A5).
  | 'scene'
  // A settled Resource refusal puts the mount's recovery in the action's place (as ErrorState).
  | 'resourceError'
  // A lifecycle caller opts a transition into urgency; static states remain silent.
  | 'accessibilitySemantics'
  | 'testID'
>>;

type _MetadataEntryKeysAreCurated = Assert<IsEqual<keyof MetadataEntry,
  | 'label'
  | 'value'
  | 'tone'
  | 'accessibilityLabel'
  | 'accessibilityLabelKey'
  | 'labelKey'
  | 'testID'
>>;

type _MenuGroupKeysAreCurated = Assert<IsEqual<keyof MenuGroup,
  | 'id'
  | 'accessibilityLabel'
  // A chooser heads its first group only (deploy-flow-final f-d2 "Looked after by").
  | 'showLabel'
  | 'items'
>>;

type _MenuRadioGroupKeysAreCurated = Assert<IsEqual<keyof MenuRadioGroup,
  | 'id'
  | 'accessibilityLabel'
  | 'selectedId'
>>;

// Author tiles forward the same presentation controls to the one shared owner.
type _AuthorSelectionTilesPropKeysAreCurated = Assert<IsEqual<keyof SelectionTilesProps,
  | 'options'
  | 'variant'
  | 'tileSizing'
  | 'previewAspectRatio'
  | 'labels'
  | 'labelLines'
  | 'surface'
  | 'density'
  | 'minimumColumns'
  | 'maximumColumns'
  | 'minimumTileWidth'
  | 'subtitleLines'
  | 'descriptionPlacement'
  | 'contentAlign'
  | 'renderOptionFooter'
  | 'renderOptionAccessory'
  | 'scroll'
  | 'accessibilityLabel'
  | 'accessibilityLabelKey'
  | 'testID'
  | 'selectionMode'
  | 'value'
  | 'onChange'
  | 'onPress'
>>;

type _AuthorSelectionTilesOptionKeysAreCurated = Assert<IsEqual<keyof SelectionTilesOption,
  | 'id'
  | 'title'
  | 'titleKey'
  | 'subtitle'
  | 'subtitleKey'
  | 'icon'
  | 'mark'
  | 'badge'
  | 'badgeKey'
  | 'testID'
  | 'preview'
  | 'previewEdge'
  | 'span'
  | 'disabled'
>>;

type _AuthorStateConsumesTheResourceOwnerSnapshot = Assert<IsEqual<StateProps['resource'], PluginUiResourceSnapshot | undefined>>;

const staticAuthorForm: FormProps['hints'] = {
  title: 'Repository settings',
  fields: [{
    path: 'visibility',
    title: 'Visibility',
    widget: 'select',
    options: [
      { value: 'private', label: 'Private' },
      { value: 'public', label: 'Public' },
    ],
  }],
};

const connectedAccountSelect: SelectProps = {
  label: 'Account',
  options: [{
    value: {
      service: { pluginId: 'acme.github', localId: 'hosting' },
      accountId: 'primary',
    },
    label: 'Primary account',
  }],
  onChange: () => undefined,
};

const hostOwnedSelectCapability: SelectProps = {
  label: 'Account',
  options: [],
  // @ts-expect-error Author option values carry JSON data, not callable host capabilities.
  value: () => undefined,
  onChange: () => undefined,
};

const hostResolvedOptionsSource: FormProps['hints'] = {
  fields: [{
    path: 'account',
    title: 'Account',
    widget: 'select',
    // @ts-expect-error Host option-source resolution is normalized before this author boundary.
    optionsSourceId: 'accounts',
  }],
};

const hostProducedConnectedAccountOptions: FormProps['hints'] = {
  fields: [{
    path: 'account',
    title: 'Account',
    widget: 'select',
    // @ts-expect-error Host account inventory is normalized into public static options.
    connectedAccountOptions: true,
  }],
};

const independentAccessoryPlacement: ItemProps = {
  title: 'Repository',
  accessoryOutsidePressable: true,
};

const privateThemeInjection: ItemProps = {
  title: 'Repository',
  // @ts-expect-error The public Item reads theme from PluginUiProvider.
  theme: undefined,
};

const privateTouchTargetInjection: ItemProps = {
  title: 'Repository',
  // @ts-expect-error The host's touch-target floor is not author-controlled.
  minimumTouchTarget: undefined,
};

const privateSecondaryActionState: ItemProps = {
  title: 'Repository',
  // @ts-expect-error Secondary-action state derives from public secondaryActions.
  hasSecondaryActions: undefined,
};

// @ts-expect-error Secondary actions always carry their public selection owner.
const secondaryActionsWithoutSelectionOwner: ItemProps = {
  title: 'Repository',
  secondaryActions: [{ id: 'inspect', label: 'Inspect' }],
};

const privateItemGroupIndex: ItemProps = {
  title: 'Repository',
  // @ts-expect-error ItemGroup owns radio indexing.
  itemGroupRadioIndex: undefined,
};

type AuthorReview = Readonly<{ id: string; title: string }>;

const authorControlledListSearch: ListSearchProps<AuthorReview> = {
  label: 'Search reviews',
  value: '',
  onValueChange: () => undefined,
  filter: (review, query) => review.title.includes(query),
};

const authorControlledListSelection: ListSelectionProps = {
  selectedKey: null,
  onSelectedKeyChange: () => undefined,
};

const authorCollectionChoice: CollectionSingleChoice<AuthorReview> = {
  value: null,
  onValueChange: () => undefined,
  isItemSelectable: (review) => review.id !== 'unavailable',
  unavailableReason: (review) => review.id === 'unavailable' ? 'Unavailable' : null,
};
const authorListChoice: ListSingleChoiceCapabilityProps<AuthorReview> = authorCollectionChoice;
const authorSingleChoice: ListSelectionProps<AuthorReview> = { single: authorListChoice };
type _SingleChoiceCannotAlsoOpenOnSelection = Assert<(
  Readonly<{ single: ListSingleChoiceCapabilityProps; selectedKey: string; onSelectedKeyChange: (key: string) => void }> extends
    ListSelectionProps ? false : true
)>;
type _SingleChoiceCannotAlsoOwnMultipleSelection = Assert<(
  Readonly<{ single: ListSingleChoiceCapabilityProps; multiple: ListMultiSelectionCapabilityProps }> extends
    ListSelectionProps ? false : true
)>;
type _CollectionChoiceCannotAlsoOwnMultipleSelection = Assert<(
  Readonly<{ single: CollectionSingleChoice<AuthorReview>; multiple: { store: ListMultiSelectionCapabilityProps['store'] } }> extends
    NonNullable<CollectionProps<AuthorReview>['selection']> ? false : true
)>;

const authorControlledList: ListProps<AuthorReview> = {
  accessibilityLabel: 'Review queue',
  items: [{ id: 'review-1', title: 'Review current changes' }],
  keyForItem: (review) => review.id,
  renderItem: (review) => review.title,
  search: authorControlledListSearch,
  selection: authorControlledListSelection,
};

// Sections and virtualization are one arm, not two components: the sectioned
// list keeps the same row renderer and reports each row's section key.
const authorSectionedList: ListProps<AuthorReview> = {
  accessibilityLabelKey: 'acme.reviewSections',
  sections: [{ key: 'blocked', title: 'Blocked', data: [{ id: 'review-1', title: 'Review current changes' }] }],
  keyForItem: (review) => review.id,
  renderItem: (review, index, sectionKey: string | null) => `${sectionKey ?? ''}:${index}:${review.title}`,
  selection: authorControlledListSelection,
};

// @ts-expect-error A selectable virtualized List owns a listbox and therefore requires an author name.
const authorSelectableListWithoutAccessibleName: ListProps<AuthorReview> = {
  items: [{ id: 'review-1', title: 'Review current changes' }],
  keyForItem: (review) => review.id,
  renderItem: (review) => review.title,
  selection: authorControlledListSelection,
};

// Ordinary virtualized lists retain their existing unnamed public shape.
const authorNonSelectableListWithoutAccessibleName: ListProps<AuthorReview> = {
  items: [{ id: 'review-1', title: 'Review current changes' }],
  keyForItem: (review) => review.id,
  renderItem: (review) => review.title,
};

// @ts-expect-error One virtualized arm per List: flat items or labelled sections.
const authorCannotMixListArms: ListProps<AuthorReview> = {
  items: [],
  keyForItem: (review) => review.id,
  renderItem: (review) => review.title,
  sections: [],
};

const privateNativeVirtualizerWindow: ListProps<AuthorReview> = {
  items: [],
  keyForItem: (review) => review.id,
  renderItem: (review) => review.title,
  // @ts-expect-error Native virtualizer calibration stays inside List.
  windowSize: 21,
};

// Keyboard navigation must agree with the rows a reader can actually choose,
// including the ones the virtualizer has not mounted, so the predicate takes the
// author's own item type rather than a rendered row.
const authorSelectionDisabledRows: ListSelectionProps<AuthorReview> = {
  defaultSelectedKey: null,
  isItemDisabled: (review, index) => review.title.length === 0 && index > 0,
  isItemActivatable: (review) => review.title !== 'Continuation',
};

const privateSelectionRovingProjection: ListSelectionProps<AuthorReview> = {
  defaultSelectedKey: null,
  // @ts-expect-error List owns the roving tab stop; authors never place it.
  tabStopIndex: 0,
};

const privateSelectionFocusInjection: ListSelectionProps = {
  selectedKey: null,
  onSelectedKeyChange: () => undefined,
  // @ts-expect-error Selection exposes a key only, never a host focus ref.
  focusRef: null,
};

const authorSelectionFocusRequest: ListSelectionProps = {
  selectedKey: null,
  onSelectedKeyChange: () => undefined,
  // Authors nominate only stable row identity; List retains reveal and the
  // physical focus target.
  focusRequest: { key: 'review-1' },
};

void staticAuthorForm;
void connectedAccountSelect;
void hostOwnedSelectCapability;
void hostResolvedOptionsSource;
void hostProducedConnectedAccountOptions;
void independentAccessoryPlacement;
void privateThemeInjection;
void privateTouchTargetInjection;
void privateSecondaryActionState;
void secondaryActionsWithoutSelectionOwner;
void privateItemGroupIndex;
void authorControlledList;
void authorSectionedList;
void authorCannotMixListArms;
void privateNativeVirtualizerWindow;
void authorSelectionDisabledRows;
void privateSelectionRovingProjection;
void privateSelectionFocusInjection;
void authorSelectionFocusRequest;
void authorFocusTarget;
void leakedPhysicalFocusTarget;

// Every public layout box reports its own measurement through the one public
// event type, so an author can name the callback's argument without reaching
// into the presentation layer for it.
type _AuthorScreenReportsMeasurement = Assert<IsEqual<
  ScreenProps['onLayout'],
  ((event: LayoutChangeEvent) => void) | undefined
>>;
type _AuthorStackReportsMeasurement = Assert<IsEqual<
  StackProps['onLayout'],
  ((event: LayoutChangeEvent) => void) | undefined
>>;
type _AuthorRowReportsMeasurement = Assert<IsEqual<
  RowProps['onLayout'],
  ((event: LayoutChangeEvent) => void) | undefined
>>;
type _AuthorScrollAreaReportsMeasurement = Assert<IsEqual<
  ScrollAreaProps['onLayout'],
  ((event: LayoutChangeEvent) => void) | undefined
>>;

const authorMeasuredLayout: LayoutChangeEvent = {
  nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 48 } },
};

// A row description is an author string or an author catalog key, exactly like
// the row's name; neither replaces the other.
//
// Each member is NAMED through indexed access rather than shown to an `extends`
// check against a sample props object. An excess property satisfies `extends`,
// so a sample-object assertion keeps passing after the very member it is named
// for is deleted from the public props; indexing a member that no longer exists
// is an error, which is the only shape that fails when the capability goes.
type _AuthorRowIsDescribedByAString = Assert<IsEqual<
  ItemProps['accessibilityHint'],
  string | undefined
>>;
type _AuthorRowDescriptionResolvesThroughTheCatalog = Assert<IsEqual<
  ItemProps['accessibilityHintKey'],
  string | undefined
>>;
type _AuthorRowNameResolvesThroughTheCatalog = Assert<IsEqual<
  ItemProps['accessibilityLabelKey'],
  string | undefined
>>;

// A search field owns its own capitalization, correction, caret and submit
// behavior instead of inheriting prose-entry defaults it cannot override.
type _AuthorSearchFieldOwnsCapitalization = Assert<IsEqual<
  TextFieldProps['autoCapitalize'],
  'none' | 'sentences' | 'words' | 'characters' | undefined
>>;
type _AuthorSearchFieldOwnsCorrection = Assert<IsEqual<
  TextFieldProps['autoCorrect'],
  boolean | undefined
>>;
type _AuthorSearchFieldOwnsItsCommitKey = Assert<IsEqual<
  TextFieldProps['onSubmitEditing'],
  (() => void) | undefined
>>;

void authorMeasuredLayout;

// A caret is state the author holds between renders, so the type of that state
// has a public name. Without it a search field can be written but the `useState`
// behind it cannot be annotated except by restating the shape.
type _AuthorNamesTheCaretItSets = Assert<IsEqual<
  TextFieldProps['selection'],
  TextSelection | undefined
>>;
type _AuthorNamesTheCaretItReceives = Assert<IsEqual<
  TextFieldProps['onSelectionChange'],
  ((selection: TextSelection) => void) | undefined
>>;

const authorHeldCaret: TextSelection = { start: 2, end: 5 };

void authorHeldCaret;
