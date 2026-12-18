import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, HAPPIER_PRESS_FEEDBACK_V1 } from '@happier-dev/plugin-ui/presentation';
import type { PluginMediaSourceSearchResultV1 } from '@happier-dev/protocol/plugins/contributions/mediaSource';
import {
  applyEmojiSkinTone,
  EMOJI_SKIN_TONES,
  type EmojiSkinTone,
} from '@happier-dev/protocol/expressions/emojiSkinTone';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import { useInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import type { PluginMediaSource } from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { buildSettingHref } from '@/components/settings/catalog/settingDeclarations';
import { TRANSCRIPT_SETTINGS } from '@/components/settings/session/transcriptSettings';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized/virtualizedListTypes';
import { MediaPicture } from '@/components/ui/media/MediaPicture';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { openAccountSettingsRoute } from '@/components/settings/shell/openAccountSettingsRoute';
import { presentSettingWriteFailure } from '@/components/settings/shell/writeFailure';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { usePersistedAccountSettingsValues, useSettingsValues } from '@/sync/store/settingsReadHooks';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { EMOJI_TYPOGRAPHY } from '@/constants/Typography';
import { t } from '@/text';

import type {
  ComposeExpressionChoice,
  ExpressionAttachmentDelivery,
  ReactionExpressionChoice,
} from './expressionChoice';
import {
  isEmojiPack,
  isStickerPack,
  projectExpressionPackBrowse,
  searchExpressions,
  type ExpressionInstalledPack,
  type ExpressionSearchResults,
  type PackExpressionItem,
} from './expressionCatalog';
import {
  recordExpressionRecent,
  useExpressionRecents,
  type ExpressionRecent,
} from './expressionRecents';
import {
  UNICODE_EMOJI_CATEGORIES,
  type UnicodeEmojiCategoryId,
} from './unicodeEmojiCatalog';
import { useExpressionGifSource } from './useExpressionMediaSources';

const expressionRowKeyExtractor = (row: Readonly<{ key: string }>) => row.key;

export type ExpressionPickerTab = 'emoji' | 'stickers' | 'gifs';

type PickerCommon = Readonly<{
  onClose: () => void;
  /** The person's installed asset packs; without them the picker offers Unicode only. */
  installedPacks?: readonly ExpressionInstalledPack[];
  testID?: string;
}>;

export type ExpressionPickerProps = PickerCommon &
  (
    | Readonly<{
        mode: 'compose';
        onPick: (choice: ComposeExpressionChoice, delivery: ExpressionAttachmentDelivery) => void;
        /** False when the host composer cannot carry an expression attachment: Unicode only, no tabs. */
        attachments?: boolean;
        showSeparateSendHint?: boolean;
      }>
    | Readonly<{
        mode: 'react';
        onPick: (choice: ReactionExpressionChoice) => void;
      }>
  );

export type ExpressionPickerViewProps = ExpressionPickerProps &
  Readonly<{
    gifSource: PluginMediaSource | null;
    askBeforeLoadingExternalGifs: boolean;
    onAlwaysLoadGifs: () => void;
    onManagePacks: () => void;
    /** Opens the Store's asset packs to browse more; the sticker rail's dashed + leads there. */
    onDiscoverPacks?: () => void;
    /** The person's skin tone for people and hand emoji; the header's hand shows it and changes it. */
    skinTone?: EmojiSkinTone;
    onChangeSkinTone?: (tone: EmojiSkinTone) => void;
    /** Opens the setting that asks before loading external GIFs; the consent footer links to it. */
    onOpenGifSettings?: () => void;
    /** Whose device history "Frequently used" reads and writes; without an Account there is none. */
    recentsScope: ServerAccountScope | null;
    initialTab?: ExpressionPickerTab;
  }>;

const EMOJI_COLUMNS = 8;
const STICKER_COLUMNS = 4;
const GIF_COLUMNS = 2;
const GIF_SEARCH_REST_MS = 300;
const IDLE_GIF_SEARCH = { kind: 'idle' } as const;
const SEARCH_GROUP_LIMIT = 48;
const NO_PACKS: readonly ExpressionInstalledPack[] = Object.freeze([]);
const EXPRESSION_PREFERENCE_KEYS = ['askBeforeLoadingExternalGifs', 'expressionSkinTone'] as const;
const SKIN_TONE_SETTING = { anchor: 'transcript.expressionSkinTone' } as const;

const CATEGORY_TITLE_KEYS = {
  people: 'agentInput.expressions.categoryPeople',
  nature: 'agentInput.expressions.categoryNature',
  food: 'agentInput.expressions.categoryFood',
  activity: 'agentInput.expressions.categoryActivity',
  travel: 'agentInput.expressions.categoryTravel',
  objects: 'agentInput.expressions.categoryObjects',
  symbols: 'agentInput.expressions.categorySymbols',
  flags: 'agentInput.expressions.categoryFlags',
} as const satisfies Record<UnicodeEmojiCategoryId, string>;

const SKIN_TONE_LABEL_KEYS = {
  default: 'agentInput.expressions.skinToneDefault',
  light: 'agentInput.expressions.skinToneLight',
  mediumLight: 'agentInput.expressions.skinToneMediumLight',
  medium: 'agentInput.expressions.skinToneMedium',
  mediumDark: 'agentInput.expressions.skinToneMediumDark',
  dark: 'agentInput.expressions.skinToneDark',
} as const satisfies Record<EmojiSkinTone, string>;
const SKIN_TONE_SAMPLE = '👋';

const CATEGORY_ICON_NAMES = {
  people: 'smiley',
  nature: 'paw-print',
  food: 'coffee',
  activity: 'game-controller',
  travel: 'globe',
  objects: 'lightbulb',
  symbols: 'heart',
  flags: 'flag',
} as const satisfies Record<UnicodeEmojiCategoryId, IconName>;

type EmojiCell =
  | Readonly<{ kind: 'unicode'; emoji: string; name: string }>
  | Readonly<{ kind: 'pack'; item: PackExpressionItem }>;

type GifCell = Readonly<{
  itemRef: string;
  label: string;
  previewUrl?: string;
}>;

type PickerRow =
  | Readonly<{ kind: 'title'; key: string; title: string; meta?: string }>
  | Readonly<{ kind: 'emoji'; key: string; cells: readonly EmojiCell[] }>
  | Readonly<{
      kind: 'stickers';
      key: string;
      cells: readonly PackExpressionItem[];
    }>
  | Readonly<{ kind: 'gifs'; key: string; cells: readonly GifCell[] }>;

function chunk<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    rows.push(items.slice(index, index + size));
  return rows;
}

function pushCells<T>(
  rows: PickerRow[],
  key: string,
  cells: readonly T[],
  columns: number,
  make: (key: string, cells: readonly T[]) => PickerRow,
): void {
  chunk(cells, columns).forEach((row, index) =>
    rows.push(make(`${key}:${index}`, row)),
  );
}

function emojiCellKey(cell: EmojiCell): string {
  return cell.kind === 'unicode'
    ? cell.emoji
    : `${cell.item.ref.packId}/${cell.item.ref.assetId}`;
}

/** A remembered pick shows only while it is still an installed member, under its current label. */
function recentCell(
  recent: ExpressionRecent,
  installed: ReadonlyMap<string, PackExpressionItem>,
): EmojiCell | null {
  if (recent.kind === 'unicode')
    return { kind: 'unicode', emoji: recent.emoji, name: recent.emoji };
  const item = installed.get(packAssetKey(recent));
  return item ? { kind: 'pack', item } : null;
}

type PackJump = Readonly<{ packId: string; title: string; uri: string | null }>;
const NO_JUMPS: readonly PackJump[] = Object.freeze([]);

/** The Emoji tab's rows and, while browsing, where each Unicode category starts (for the footer strip). */
export function buildEmojiRows(
  query: string,
  packs: readonly ExpressionInstalledPack[],
  recents: readonly ExpressionRecent[],
  skinTone: EmojiSkinTone = 'default',
  searchResults?: ExpressionSearchResults,
): Readonly<{
  rows: readonly PickerRow[];
  categoryRowIndex: ReadonlyMap<UnicodeEmojiCategoryId, number>;
  packRowIndex: ReadonlyMap<string, number>;
  packJumps: readonly PackJump[];
}> {
  const rows: PickerRow[] = [];
  const categoryRowIndex = new Map<UnicodeEmojiCategoryId, number>();
  const packRowIndex = new Map<string, number>();
  const emojiRow = (key: string, cells: readonly EmojiCell[]): PickerRow => ({
    kind: 'emoji',
    key,
    cells,
  });
  if (query.trim().length > 0) {
    const results = searchResults ?? searchExpressions(query, packs, SEARCH_GROUP_LIMIT);
    const cells: EmojiCell[] = [
      ...results.customEmoji.map((item): EmojiCell => ({ kind: 'pack', item })),
      ...results.unicode.map((entry): EmojiCell => ({
        kind: 'unicode',
        emoji: applyEmojiSkinTone(entry.emoji, skinTone),
        name: entry.name,
      })),
    ];
    pushCells(rows, 'search', cells, EMOJI_COLUMNS, emojiRow);
    return { rows, categoryRowIndex, packRowIndex, packJumps: NO_JUMPS };
  }
  const { installed, groups } = projectExpressionPackBrowse(packs.filter(isEmojiPack));
  const recentCells = recents.flatMap(
    (recent) => recentCell(recent, installed) ?? [],
  );
  if (recentCells.length > 0) {
    rows.push({
      kind: 'title',
      key: 'recent',
      title: t('agentInput.expressions.frequentlyUsed'),
    });
    pushCells(rows, 'recent', recentCells, EMOJI_COLUMNS, emojiRow);
  }
  for (const pack of groups) {
    packRowIndex.set(pack.packId, rows.length);
    rows.push({ kind: 'title', key: `pack:${pack.packId}`, title: pack.title });
    const cells = pack.items.map((item): EmojiCell => ({
      kind: 'pack',
      item,
    }));
    pushCells(rows, `pack:${pack.packId}`, cells, EMOJI_COLUMNS, emojiRow);
  }
  for (const category of UNICODE_EMOJI_CATEGORIES) {
    categoryRowIndex.set(category.id, rows.length);
    rows.push({
      kind: 'title',
      key: `category:${category.id}`,
      title: t(CATEGORY_TITLE_KEYS[category.id]),
    });
    const cells = category.emoji.map((entry): EmojiCell => ({
      kind: 'unicode',
      emoji: applyEmojiSkinTone(entry.emoji, skinTone),
      name: entry.name,
    }));
    pushCells(rows, `category:${category.id}`, cells, EMOJI_COLUMNS, emojiRow);
  }
  return { rows, categoryRowIndex, packRowIndex, packJumps: groups };
}

/** The Stickers tab's rows and, while browsing, where each installed pack starts (for the pack rail). */
export function buildStickerRows(
  query: string,
  packs: readonly ExpressionInstalledPack[],
  recents: readonly ExpressionRecent[],
  searchResults?: ExpressionSearchResults,
): Readonly<{ rows: readonly PickerRow[]; packRowIndex: ReadonlyMap<string, number>; packJumps: readonly PackJump[] }> {
  const rows: PickerRow[] = [];
  const packRowIndex = new Map<string, number>();
  const stickerRow = (
    key: string,
    cells: readonly PackExpressionItem[],
  ): PickerRow => ({ kind: 'stickers', key, cells });
  if (query.trim().length > 0) {
    pushCells(
      rows,
      'search',
      (searchResults ?? searchExpressions(query, packs, SEARCH_GROUP_LIMIT)).stickers,
      STICKER_COLUMNS,
      stickerRow,
    );
    return { rows, packRowIndex, packJumps: NO_JUMPS };
  }
  const { installed, groups } = projectExpressionPackBrowse(packs.filter(isStickerPack));
  const recentStickers = recents.flatMap((recent) =>
    recent.kind === 'pack_asset' ? installed.get(packAssetKey(recent)) ?? [] : [],
  );
  if (recentStickers.length > 0) {
    rows.push({ kind: 'title', key: 'recent', title: t('agentInput.expressions.recentlyUsed') });
    pushCells(rows, 'recent', recentStickers.slice(0, STICKER_COLUMNS), STICKER_COLUMNS, stickerRow);
  }
  for (const pack of groups) {
    packRowIndex.set(pack.packId, rows.length);
    rows.push({ kind: 'title', key: `pack:${pack.packId}`, title: pack.title });
    pushCells(rows, `pack:${pack.packId}`, pack.items, STICKER_COLUMNS, stickerRow);
  }
  return { rows, packRowIndex, packJumps: groups };
}

type GifSearchState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'loading'; items: readonly GifCell[] }>
  | Readonly<{ kind: 'results'; items: readonly GifCell[] }>
  | Readonly<{ kind: 'failed' }>;

function readGifItems(
  result: PluginMediaSourceSearchResultV1,
): readonly GifCell[] | null {
  return result.kind === 'results' ? result.items : null;
}

/**
 * Searches the GIF source while `enabled`: never before consent, so no query and no image request leaves
 * the device until the person chooses. Searching waits for typing to settle. Trending loads immediately.
 */
function useGifSearch(
  source: PluginMediaSource | null,
  query: string,
  enabled: boolean,
  attempt: number,
): GifSearchState {
  const [search, setSearch] = React.useState<Readonly<{ source: PluginMediaSource; state: GifSearchState }> | null>(null);
  React.useEffect(() => {
    if (!source || !enabled) return;
    const controller = new AbortController();
    setSearch(previous => {
      const state = previous?.source === source ? previous.state : IDLE_GIF_SEARCH;
      const items = state.kind === 'results' || state.kind === 'loading' ? state.items : [];
      return { source, state: { kind: 'loading', items } };
    });
    const search = () => void source.search({ query }, controller.signal).then(
      (outcome) => {
        if (controller.signal.aborted) return;
        const items = outcome.ok ? readGifItems(outcome.result) : null;
        setSearch({ source, state: items ? { kind: 'results', items } : { kind: 'failed' } });
      },
      () => {
        if (!controller.signal.aborted) setSearch({ source, state: { kind: 'failed' } });
      },
    );
    const timer = query ? setTimeout(search, GIF_SEARCH_REST_MS) : undefined;
    if (!query) search();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, enabled, query, source]);
  return enabled && search && search.source === source ? search.state : IDLE_GIF_SEARCH;
}

/** The picker with its live owners: the projected GIF source, the consent setting and the Store route. */
export function ExpressionPicker(
  props: ExpressionPickerProps & Readonly<{ accountLifetime?: ServerAccountScopeLifetime | null }>,
): React.ReactElement {
  const { accountLifetime } = props;
  const usesAmbientAccount = accountLifetime === undefined;
  const boundScope = accountLifetime?.isCurrent() ? accountLifetime.scope : null;
  const focusedScope = useAccountSettingsScope(!usesAmbientAccount);
  const usesFocusedSettings = usesAmbientAccount || areServerAccountScopesEqual(focusedScope, boundScope);
  const { source, context } = useExpressionGifSource(usesAmbientAccount
    || (props.mode === 'compose' && boundScope !== null && usesFocusedSettings));
  const ambientLifetime = context.accountLifetime;
  const scope = usesAmbientAccount && ambientLifetime?.isCurrent() ? ambientLifetime.scope : boundScope;
  const focusedSettings = useSettingsValues(usesFocusedSettings ? EXPRESSION_PREFERENCE_KEYS : []);
  const retainedSettings = usePersistedAccountSettingsValues(usesFocusedSettings ? null : scope,
    EXPRESSION_PREFERENCE_KEYS, { requireAccepted: true });
  const preferences = usesFocusedSettings ? focusedSettings : retainedSettings;
  const askBeforeLoadingExternalGifs = preferences?.askBeforeLoadingExternalGifs
    ?? settingsDefaults.askBeforeLoadingExternalGifs;
  const skinTone = preferences?.expressionSkinTone ?? settingsDefaults.expressionSkinTone;
  const storeInstalledPacks = useInstalledAssetPacks(props.installedPacks === undefined, accountLifetime);
  const writeSetting = useSettingActionWriter({ accountLifetime });
  const writePreference = React.useCallback((setting: Parameters<typeof writeSetting>[0],
    value: Parameters<typeof writeSetting>[1]) => {
    const presentFailure = (failure: unknown) => {
      if (writeSetting.isAccountCurrent(setting)) presentSettingWriteFailure(failure);
    };
    fireAndForget(writeSetting(setting, value).then(result => {
      if (!result.ok) presentFailure(result);
    }, presentFailure), { tag: 'expressions.settingWrite' });
  }, [writeSetting]);
  const router = useRouter();
  const { onClose } = props;
  const openPickerRoute = React.useCallback((href: string) => {
    if (accountLifetime === undefined) {
      onClose();
      router.push(href as never);
    } else if (accountLifetime?.isCurrent()) {
      onClose();
      void openAccountSettingsRoute(accountLifetime.scope.serverId, () => router.push(href as never));
    }
  }, [accountLifetime, onClose, router]);
  const onManagePacks = React.useCallback(() => {
    openPickerRoute(buildPluginsHomeRoute('app', { view: 'installed', kind: 'asset' }));
  }, [openPickerRoute]);
  const onDiscoverPacks = React.useCallback(() => {
    openPickerRoute(buildPluginsHomeRoute('app', { view: 'kind', kind: 'asset' }));
  }, [openPickerRoute]);
  const onAlwaysLoadGifs = React.useCallback(
    () => writePreference(TRANSCRIPT_SETTINGS.settings.askBeforeLoadingExternalGifs, false),
    [writePreference],
  );
  const setSkinTone = React.useCallback((tone: EmojiSkinTone) => writePreference(SKIN_TONE_SETTING, tone),
    [writePreference]);
  const onOpenGifSettings = React.useCallback(() => {
    openPickerRoute(buildSettingHref(SETTINGS_ROUTES.transcript,
      TRANSCRIPT_SETTINGS.settings.askBeforeLoadingExternalGifs));
  }, [openPickerRoute]);
  return (
    <ExpressionPickerView
      {...props}
      installedPacks={props.installedPacks ?? storeInstalledPacks}
      gifSource={usesAmbientAccount || areServerAccountScopesEqual(scope, context.accountLifetime?.scope) ? source : null}
      askBeforeLoadingExternalGifs={askBeforeLoadingExternalGifs}
      onAlwaysLoadGifs={onAlwaysLoadGifs}
      onManagePacks={onManagePacks}
      onDiscoverPacks={onDiscoverPacks}
      skinTone={skinTone}
      onChangeSkinTone={usesAmbientAccount || scope ? setSkinTone : undefined}
      onOpenGifSettings={onOpenGifSettings}
      recentsScope={scope}
    />
  );
}

export function ExpressionPickerView(
  props: ExpressionPickerViewProps,
): React.ReactElement {
  const { theme } = useUnistyles();
  // Picture boxes follow the cells: a custom emoji fills its glyph box, a sticker its quarter-width tile.
  const emojiImageSize = React.useMemo(() => ({ width: theme.space.s24, height: theme.space.s24 }), [theme.space.s24]);
  const stickerImageSize = React.useMemo(
    () => ({ width: theme.space.s48 + theme.space.s24, height: theme.space.s48 + theme.space.s24 }),
    [theme.space.s24, theme.space.s48],
  );
  const packs = props.installedPacks ?? NO_PACKS;
  const offersAttachments =
    props.mode === 'compose' && props.attachments !== false;
  const tabs = React.useMemo(() => {
    if (!offersAttachments) return [];
    const list: { id: ExpressionPickerTab; label: string }[] = [
      { id: 'emoji', label: t('agentInput.expressions.tabEmoji') },
      { id: 'stickers', label: t('agentInput.expressions.tabStickers') },
    ];
    if (props.gifSource)
      list.push({ id: 'gifs', label: t('agentInput.expressions.tabGifs') });
    return list;
  }, [offersAttachments, props.gifSource]);
  const [requestedTab, setTab] = React.useState<ExpressionPickerTab>(
    props.initialTab ?? 'emoji',
  );
  // A tab whose owner withdrew (no GIF source any more) falls back to Emoji instead of an empty body.
  const tab: ExpressionPickerTab = tabs.some(
    (entry) => entry.id === requestedTab,
  )
    ? requestedTab
    : 'emoji';
  const [query, setQuery] = React.useState('');
  const [toneStripOpen, setToneStripOpen] = React.useState(false);
  const skinTone = props.skinTone ?? 'default';
  const { recentsScope } = props;
  const recents = useExpressionRecents(recentsScope);
  const [gifConsent, setGifConsent] = React.useState<string | null>(null);
  const [gifAttempt, setGifAttempt] = React.useState(0);
  const emojiPacks =
    offersAttachments || props.mode === 'react' ? packs : NO_PACKS;
  const gifsVisible = tab === 'gifs' && props.gifSource !== null;
  const gifConsentTarget = props.gifSource
    ? JSON.stringify([recentsScope?.serverId, recentsScope?.accountId, props.gifSource.id])
    : null;
  const needsConsent =
    gifsVisible && props.askBeforeLoadingExternalGifs && gifConsent !== gifConsentTarget;
  const gifState = useGifSearch(
    props.gifSource,
    query.trim(),
    gifsVisible && !needsConsent,
    gifAttempt,
  );
  const listRef = React.useRef<VirtualizedListRef>(null);

  const searching = query.trim().length > 0;
  const searchingInstalled = searching && tab !== 'gifs';
  const searchResults = React.useMemo(
    () => searchingInstalled ? searchExpressions(query, emojiPacks, SEARCH_GROUP_LIMIT) : undefined,
    [emojiPacks, query, searchingInstalled],
  );
  const emoji = React.useMemo(
    () => tab === 'emoji' ? buildEmojiRows(query, emojiPacks, recents, skinTone, searchResults) : null,
    [emojiPacks, query, recents, searchResults, skinTone, tab],
  );
  const stickerRows = React.useMemo(
    () => (tab === 'stickers' ? buildStickerRows(query, packs, recents, searchResults) : null),
    [packs, query, recents, searchResults, tab],
  );
  const rows: readonly PickerRow[] = React.useMemo(() => {
    if (emoji) return emoji.rows;
    if (stickerRows) return stickerRows.rows;
    if (gifState.kind === 'results' || gifState.kind === 'loading') {
      const result: PickerRow[] = [];
      pushCells(result, 'gif', gifState.items, GIF_COLUMNS, (key, cells) => ({
        kind: 'gifs',
        key,
        cells,
      }));
      return result;
    }
    return [];
  }, [emoji, gifState, stickerRows]);

  const { mode, onPick } = props;
  const pickEmoji = React.useCallback(
    (cell: EmojiCell) => {
      const choice =
        cell.kind === 'unicode'
          ? ({ kind: 'unicode', emoji: cell.emoji } as const)
          : cell.item.ref;
      if (recentsScope) recordExpressionRecent(recentsScope, choice);
      if (mode === 'compose') onPick(choice, 'draft');
      else onPick(choice);
    },
    [mode, onPick, recentsScope],
  );
  const pickSticker = React.useCallback(
    (item: PackExpressionItem) => {
      if (mode !== 'compose') return;
      if (recentsScope) recordExpressionRecent(recentsScope, item.ref);
      onPick(item.ref, 'send');
    },
    [mode, onPick, recentsScope],
  );
  const gifSource = props.gifSource;
  const pickGif = React.useCallback(
    (cell: GifCell) => {
      if (mode !== 'compose' || !gifSource) return;
      onPick({
        kind: 'linked_gif',
        providerId: gifSource.id,
        vendorId: cell.itemRef,
        label: cell.label,
        attribution: gifSource.providerName,
      }, 'send');
    },
    [gifSource, mode, onPick],
  );

  const renderItem = React.useCallback(
    ({ item }: { item: PickerRow }) => {
      switch (item.kind) {
        case 'title':
          return (
            <View style={styles.sectionTitle}>
              <Text
                variant="meta"
                emphasis="semiBold"
                style={styles.sectionTitleText}
                numberOfLines={1}
              >
                {item.title}
              </Text>
            </View>
          );
        case 'emoji':
          return (
            <View style={styles.cellRow}>
              {item.cells.map((cell) => (
                <HappierPressable
                  key={emojiCellKey(cell)}
                  testID={`expression-emoji-${emojiCellKey(cell)}`}
                  accessibilityRole="button"
                  accessibilityLabel={
                    cell.kind === 'unicode'
                      ? cell.name
                      : `:${cell.item.ref.label}:`
                  }
                  onPress={() => pickEmoji(cell)}
                  style={(state) => [
                    styles.emojiCell,
                    state.hovered || state.pressed ? styles.cellActive : null,
                  ]}
                >
                  {cell.kind === 'unicode' ? (
                    <Text variant="title" style={styles.emojiGlyph}>
                      {cell.emoji}
                    </Text>
                  ) : (
                    <MediaPicture
                      kind="image"
                      uri={cell.item.uri}
                      size={emojiImageSize}
                      fit="contain"
                    />
                  )}
                </HappierPressable>
              ))}
              {Array.from(
                { length: EMOJI_COLUMNS - item.cells.length },
                (_, index) => (
                  <View key={`spacer-${index}`} style={styles.cellSpacer} />
                ),
              )}
            </View>
          );
        case 'stickers':
          return (
            <View style={styles.cellRow}>
              {item.cells.map((cell) => (
                <HappierPressable
                  key={`${cell.ref.packId}/${cell.ref.assetId}`}
                  testID={`expression-sticker-${cell.ref.assetId}`}
                  accessibilityRole="button"
                  accessibilityLabel={cell.ref.label}
                  onPress={() => pickSticker(cell)}
                  style={(state) => [
                    styles.stickerCell,
                    state.hovered || state.pressed ? styles.cellActive : null,
                  ]}
                >
                  <MediaPicture
                    kind="image"
                    uri={cell.uri}
                    size={stickerImageSize}
                    fit="contain"
                  />
                </HappierPressable>
              ))}
              {Array.from(
                { length: STICKER_COLUMNS - item.cells.length },
                (_, index) => (
                  <View key={`spacer-${index}`} style={styles.cellSpacer} />
                ),
              )}
            </View>
          );
        case 'gifs':
          return (
            <View style={styles.gifRow}>
              {item.cells.map((cell) => (
                <HappierPressable
                  key={cell.itemRef}
                  testID={`expression-gif-${cell.itemRef}`}
                  accessibilityRole="button"
                  accessibilityLabel={cell.label}
                  onPress={() => pickGif(cell)}
                  style={(state) => [
                    styles.gifCell,
                    state.hovered || state.pressed
                      ? styles.gifCellActive
                      : null,
                  ]}
                >
                  {cell.previewUrl ? (
                    <MediaPicture
                      kind="image"
                      uri={cell.previewUrl}
                      size={null}
                      fit="cover"
                      style={styles.gifPicture}
                      accessibilityLabel={cell.label}
                    />
                  ) : (
                    <Text
                      variant="meta"
                      numberOfLines={2}
                      style={styles.gifLabel}
                    >
                      {cell.label}
                    </Text>
                  )}
                </HappierPressable>
              ))}
              {item.cells.length < GIF_COLUMNS ? (
                <View style={styles.gifSpacer} />
              ) : null}
            </View>
          );
      }
    },
    [emojiImageSize, pickEmoji, pickGif, pickSticker, stickerImageSize],
  );

  const searchPlaceholder =
    tab === 'gifs' && props.gifSource
      ? t('agentInput.expressions.searchGifs', {
          name: props.gifSource.providerName,
        })
      : tab === 'stickers'
        ? t('agentInput.expressions.searchStickers')
        : t('agentInput.expressions.searchEmoji');

  const scrollToRow = React.useCallback((index: number | undefined) => {
    if (index !== undefined) listRef.current?.scrollToIndex({ index, animated: false });
  }, []);
  const packGlyphSize = React.useMemo(() => ({ width: theme.space.s16, height: theme.space.s16 }), [theme.space.s16]);
  const railGlyphSize = React.useMemo(() => ({ width: theme.space.s24, height: theme.space.s24 }), [theme.space.s24]);
  const emojiPackJumps = emoji?.packJumps ?? NO_JUMPS;
  const stickerPackJumps = stickerRows?.packJumps ?? NO_JUMPS;
  const [activeStickerPack, setActiveStickerPack] = React.useState<string | null>(null);
  const hasRecentStickers = stickerRows?.rows[0]?.key === 'recent';
  const stickerRail =
    tab === 'stickers' && !searching && stickerPackJumps.length > 0 ? (
      <View style={styles.packRail} testID="expression-picker-pack-rail">
        {hasRecentStickers ? (
          <HappierPressable
            testID="expression-picker-pack:recent"
            accessibilityRole="button"
            accessibilityLabel={t('agentInput.expressions.recentlyUsed')}
            onPress={() => {
              setActiveStickerPack('recent');
              scrollToRow(0);
            }}
            style={(state) => [
              styles.railItem,
              activeStickerPack === 'recent' ? styles.railItemOn : null,
              state.hovered || state.pressed ? styles.cellActive : null,
            ]}
          >
            <Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />
          </HappierPressable>
        ) : null}
        {stickerPackJumps.map((jump, index) => {
          const on = activeStickerPack === jump.packId || (activeStickerPack === null && index === 0);
          return (
            <HappierPressable
              key={jump.packId}
              testID={`expression-picker-pack:${jump.packId}`}
              accessibilityRole="button"
              accessibilityLabel={jump.title}
              accessibilityState={{ selected: on }}
              onPress={() => {
                setActiveStickerPack(jump.packId);
                scrollToRow(stickerRows?.packRowIndex.get(jump.packId));
              }}
              style={(state) => [
                styles.railItem,
                on ? styles.railItemOn : null,
                state.hovered || state.pressed ? styles.cellActive : null,
              ]}
            >
              {jump.uri ? (
                <MediaPicture kind="image" uri={jump.uri} size={railGlyphSize} fit="contain" />
              ) : null}
            </HappierPressable>
          );
        })}
        {props.onDiscoverPacks ? (
          <>
            <View style={styles.railDivider} />
            <HappierPressable
              testID="expression-picker-pack-discover"
              accessibilityRole="button"
              accessibilityLabel={t('agentInput.expressions.morePacks')}
              onPress={props.onDiscoverPacks}
              style={(state) => [
                styles.railStore,
                state.hovered || state.pressed ? styles.cellActive : null,
              ]}
            >
              <Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />
            </HappierPressable>
          </>
        ) : null}
      </View>
    ) : null;
  const body = (() => {
    if (tab === 'stickers' && !searching && rows.length === 0) {
      return (
        <SurfaceStateCard
          testID="expression-picker-stickers-empty"
          kind="empty"
          layout="centered"
          iconName="image"
          title={t('agentInput.expressions.stickersEmptyTitle')}
          reason={t('agentInput.expressions.stickersEmptyReason')}
          action={{
            label: t('agentInput.expressions.manageInStore'),
            onPress: props.onManagePacks,
          }}
        />
      );
    }
    if (needsConsent && props.gifSource) {
      const name = props.gifSource.providerName;
      return (
        <SurfaceStateCard
          testID="expression-picker-gif-consent"
          kind="empty"
          layout="centered"
          iconName="gif"
          title={t('agentInput.expressions.consentTitle', { name })}
          reason={t('agentInput.expressions.consentReason', { name })}
          action={{
            label: t('agentInput.expressions.loadOnce'),
              testID: 'expression-picker-gif-load-once',
            onPress: () => setGifConsent(gifConsentTarget),
          }}
          secondaryAction={{
            label: t('agentInput.expressions.alwaysLoad'),
              testID: 'expression-picker-gif-always-load',
            onPress: () => {
              setGifConsent(gifConsentTarget);
              props.onAlwaysLoadGifs();
            },
          }}
        />
      );
    }
    if (tab === 'gifs' && gifState.kind === 'failed') {
      return (
        <SurfaceStateCard
          testID="expression-picker-gif-failed"
          kind="error"
          layout="centered"
          title={t('agentInput.expressions.gifsFailed')}
          reason={t('agentInput.expressions.gifsFailedReason')}
          action={{
            label: t('agentInput.expressions.retry'),
            onPress: () => setGifAttempt((value) => value + 1),
          }}
        />
      );
    }
    if (tab === 'gifs' && gifState.kind === 'loading' && rows.length === 0) {
      return (
        <SurfaceStateCard
          testID="expression-picker-gif-loading"
          kind="loading"
          size="line"
          lineDensity="menu"
          title={t('agentInput.expressions.tabGifs')}
        />
      );
    }
    if (rows.length === 0 && (searching || tab === 'gifs')) {
      return (
        <SurfaceStateCard
          testID="expression-picker-no-matches"
          kind="empty"
          size="line"
          lineDensity="menu"
          title={t('agentInput.expressions.noMatches')}
          reason={t('agentInput.expressions.noMatchesReason')}
        />
      );
    }
    return (
      <VirtualizedList
        ref={listRef}
        testID="expression-picker-list"
        data={rows}
        renderItem={renderItem}
        keyExtractor={expressionRowKeyExtractor}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={tab === 'gifs' ? styles.gifListContent : styles.listContent}
      />
    );
  })();

  const footer = (() => {
    if (needsConsent && props.gifSource) {
      return (
        <View
          style={[styles.footer, styles.footerSpread]}
          testID="expression-picker-gif-consent-footer"
        >
          <Text variant="micro" style={[styles.footerText, styles.footerHint]} numberOfLines={2}>
            {t('agentInput.expressions.consentFooter')}
          </Text>
          {props.onOpenGifSettings ? (
            <TextLinkButton
              testID="expression-picker-gif-consent-settings"
              size="meta"
              verticalReach={4}
              label={t('agentInput.expressions.consentSettings')}
              onPress={props.onOpenGifSettings}
            />
          ) : null}
        </View>
      );
    }
    if (emoji && !searching) {
      return (
        <View style={styles.footer} testID="expression-picker-categories">
          {emoji.rows[0]?.key === 'recent' ? (
            <HappierPressable
              testID="expression-picker-category:recent"
              accessibilityRole="button"
              accessibilityLabel={t('agentInput.expressions.frequentlyUsed')}
              onPress={() => scrollToRow(0)}
              style={(state) => [
                styles.categoryButton,
                state.hovered || state.pressed ? styles.cellActive : null,
              ]}
            >
              <Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            </HappierPressable>
          ) : null}
          {UNICODE_EMOJI_CATEGORIES.map((category) => (
            <HappierPressable
              key={category.id}
              accessibilityRole="button"
              accessibilityLabel={t(CATEGORY_TITLE_KEYS[category.id])}
              onPress={() => {
                const index = emoji.categoryRowIndex.get(category.id);
                if (index !== undefined)
                  listRef.current?.scrollToIndex({ index, animated: false });
              }}
              style={(state) => [
                styles.categoryButton,
                state.hovered || state.pressed ? styles.cellActive : null,
              ]}
            >
              <Icon
                name={CATEGORY_ICON_NAMES[category.id]}
                size={ICON_SIZE.sm}
                color={theme.colors.text.secondary}
              />
            </HappierPressable>
          ))}
          {emojiPackJumps.length > 0 ? <View style={styles.railDivider} /> : null}
          {emojiPackJumps.map((jump) => (
            <HappierPressable
              key={jump.packId}
              testID={`expression-picker-emoji-pack:${jump.packId}`}
              accessibilityRole="button"
              accessibilityLabel={jump.title}
              onPress={() => scrollToRow(emoji.packRowIndex.get(jump.packId))}
              style={(state) => [
                styles.categoryButton,
                state.hovered || state.pressed ? styles.cellActive : null,
              ]}
            >
              {jump.uri ? (
                <MediaPicture kind="image" uri={jump.uri} size={packGlyphSize} fit="contain" />
              ) : null}
            </HappierPressable>
          ))}
        </View>
      );
    }
    if (tab === 'stickers' && rows.length > 0) {
      return (
        <View style={[styles.footer, styles.footerSpread]}>
          {props.mode === 'compose' && props.showSeparateSendHint !== false ? (
            <Text variant="micro" style={styles.footerText}>
              {t('agentInput.expressions.sendsAsMessage')}
            </Text>
          ) : null}
          <TextLinkButton
            size="meta"
            verticalReach={4}
            label={t('agentInput.expressions.manageInStore')}
            onPress={props.onManagePacks}
          />
        </View>
      );
    }
    if (tab === 'gifs' && props.gifSource && !needsConsent) {
      return (
        <View
          style={[styles.footer, styles.footerSpread]}
          testID="expression-picker-gif-attribution"
        >
          <Text variant="micro" style={styles.footerText}>
            {t('agentInput.expressions.familySafe')}
          </Text>
          <Text variant="micro" style={styles.footerText}>
            {t('agentInput.expressions.poweredBy', {
              name: props.gifSource.providerName,
            })}
          </Text>
        </View>
      );
    }
    return null;
  })();

  return (
    <View style={styles.root} testID={props.testID ?? 'expression-picker'}>
      <View style={styles.head}>
        {props.mode === 'react' ? (
          <Text variant="label" emphasis="semiBold" accessibilityRole="header" style={styles.reactTitle}>
            {t('agentInput.expressions.react')}
          </Text>
        ) : tabs.length > 1 ? (
          <View style={styles.headTabs}>
            <SegmentedTabBar
              tabs={tabs}
              activeTabId={tab}
              onSelectTab={(next) => {
                setTab(next);
                setQuery('');
              }}
              testIDPrefix="expression-picker-tab"
              accessibilityLabel={t('agentInput.expressions.open')}
            />
          </View>
        ) : null}
        {props.onChangeSkinTone && !needsConsent ? (
          <HappierPressable
            testID="expression-picker-skin-tone"
            accessibilityRole="button"
            accessibilityLabel={t('agentInput.expressions.skinTone')}
            accessibilityState={{ expanded: toneStripOpen }}
            onPress={() => setToneStripOpen((open) => !open)}
            style={(state) => [
              styles.toneButton,
              styles.toneTrigger,
              toneStripOpen || state.hovered || state.pressed ? styles.cellActive : null,
            ]}
          >
            <Text variant="body" style={styles.emojiGlyph}>
              {applyEmojiSkinTone(SKIN_TONE_SAMPLE, skinTone)}
            </Text>
          </HappierPressable>
        ) : null}
      </View>
      {toneStripOpen && props.onChangeSkinTone && !needsConsent ? (
        <View
          style={styles.toneStrip}
          testID="expression-picker-skin-tones"
          accessibilityRole="radiogroup"
          accessibilityLabel={t('agentInput.expressions.skinTone')}
        >
          {EMOJI_SKIN_TONES.map((tone) => (
            <HappierPressable
              key={tone}
              testID={`expression-picker-skin-tone:${tone}`}
              accessibilityRole="radio"
              accessibilityLabel={t(SKIN_TONE_LABEL_KEYS[tone])}
              accessibilityState={{ checked: tone === skinTone }}
              onPress={() => {
                setToneStripOpen(false);
                if (tone !== skinTone) props.onChangeSkinTone?.(tone);
              }}
              style={(state) => [
                styles.toneButton,
                tone === skinTone ? styles.railItemOn : null,
                state.hovered || state.pressed ? styles.cellActive : null,
              ]}
            >
              <Text variant="body" style={styles.emojiGlyph}>
                {applyEmojiSkinTone(SKIN_TONE_SAMPLE, tone)}
              </Text>
            </HappierPressable>
          ))}
        </View>
      ) : null}
      {needsConsent ? null : (
        <View style={styles.search}>
          <CompactSearchField
            value={query}
            onChangeText={setQuery}
            placeholder={searchPlaceholder}
            menuSearch
            testID="expression-picker-search"
          />
        </View>
      )}
      {stickerRail}
      <View style={styles.body}>{body}</View>
      {footer}
    </View>
  );
}


const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.base },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
    paddingTop: theme.space.s10,
    paddingBottom: theme.space.s8,
    minHeight: theme.space.s48,
  },
  headTabs: { flex: 1, minWidth: 0 },
  toneTrigger: { marginStart: 'auto' },
  toneButton: {
    flexShrink: 0,
    width: theme.space.s32,
    height: theme.space.s32,
    borderRadius: theme.borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toneStrip: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s8,
  },
  search: { paddingHorizontal: theme.space.s12, paddingBottom: theme.space.s8 },
  packRail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s12,
    paddingBottom: theme.space.s8,
  },
  railItem: {
    width: theme.space.s40,
    height: theme.space.s40,
    borderRadius: theme.borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railItemOn: { backgroundColor: theme.colors.surface.selected },
  railDivider: {
    width: StyleSheet.hairlineWidth,
    height: theme.space.s16,
    marginHorizontal: theme.space.s4,
    backgroundColor: theme.colors.border.divider,
  },
  railStore: {
    width: theme.space.s32,
    height: theme.space.s32,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.colors.border.strong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1, minHeight: 0 },
  listContent: {
    paddingHorizontal: theme.space.s8,
    paddingBottom: theme.space.s8,
  },
  gifListContent: {
    paddingTop: theme.space.s8,
    paddingHorizontal: theme.space.s8,
    paddingBottom: theme.space.s8,
  },
  sectionTitle: {
    paddingHorizontal: theme.space.s4,
    paddingTop: theme.space.s12,
    paddingBottom: theme.space.s4,
  },
  sectionTitleText: { color: theme.colors.text.secondary },
  cellRow: { flexDirection: 'row', gap: theme.space.s4 },
  gifRow: { flexDirection: 'row', gap: theme.space.s8 },
  // Columns share the row: a phone panel narrower than eight 40 px cells keeps all eight on screen (W5 QA).
  emojiCell: {
    flex: 1,
    height: theme.space.s40,
    borderRadius: theme.borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Primary ink and the colour emoji face: a text-presentation glyph never falls back to a faint outline (Plan E).
  emojiGlyph: { textAlign: 'center', color: theme.colors.text.primary, ...EMOJI_TYPOGRAPHY },
  reactTitle: { color: theme.colors.text.primary },
  cellActive: { backgroundColor: theme.colors.surface.hover },
  stickerCell: {
    flex: 1,
    aspectRatio: 1,
    borderRadius: theme.borderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.space.s4,
  },
  cellSpacer: { flex: 1 },
  gifCell: {
    flex: 1,
    aspectRatio: 4 / 3,
    borderRadius: theme.borderRadius.md,
    overflow: 'hidden',
    backgroundColor: theme.colors.surface.inset,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: theme.space.s8,
  },
  gifCellActive: { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle },
  gifPicture: { width: '100%', height: '100%' },
  gifLabel: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s8,
    textAlign: 'center',
  },
  gifSpacer: { flex: 1 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s4,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.divider,
  },
  footerSpread: {
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s6,
    minHeight: theme.space.s32,
  },
  footerText: { color: theme.colors.text.tertiary },
  footerHint: { flexShrink: 1 },
  categoryButton: {
    width: theme.space.s32,
    height: theme.space.s32,
    borderRadius: theme.borderRadius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
}));
