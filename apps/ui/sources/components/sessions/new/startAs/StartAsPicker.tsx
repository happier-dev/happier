import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import {
  PhoneSheetPushContext,
  usePhoneSheetPush,
} from '@/components/ui/popover/phoneSheetPush';
import {
  SelectionList,
  type SelectionListProps,
  type SelectionListOption,
    type SelectionListSectionDescriptor,
  type SelectionListStep,
} from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';

import { StartAsDetailsBody, StartAsRowFacts } from './StartAsDetails';
import { useStartAsRowOption } from './useStartAsRowOption';
import {
  startAsChoiceKey,
  type StartAsChoice,
  type StartAsFact,
  type StartAsListRow,
  type StartAsSection,
} from './startAsPickerTypes';

/** The list and, beside it, what the highlighted row starts (lab `startAs:ext`); narrower, the list stands alone. */
const START_AS_DETAIL_PANE = Object.freeze({
  minListWidthPx: 400,
  widthPx: 360,
});
const HIDDEN_UNDER_STEP = Object.freeze({ display: 'none' as const });
const RECENT_SECTION_ID = 'recent';
type StartFacts = Pick<StartAsPickerProps, 'selected' | 'composerFacts' | 'startFacts'>;
const StartFactsContext = React.createContext<StartFacts>({ selected: null, composerFacts: [] });

/** The details of a row, with the sources of its values once it is the one this start uses. */
function StartAsRowDetails({ row, titled }: Readonly<{ row: StartAsListRow; titled?: boolean }>) {
  const { selected, composerFacts, startFacts } = React.useContext(StartFactsContext);
  const chosen = selected !== null && startAsChoiceKey(selected) === startAsChoiceKey(row);
  return <StartAsDetailsBody row={row} composerFacts={composerFacts} startFacts={chosen ? startFacts : undefined} titled={titled} />;
}

/** A sheet has no pane beside its list, so what the chosen row starts with ends the list (lab `startAs`, phone). */
function StartAsChosenFacts({ row }: Readonly<{ row: StartAsListRow }>) {
  const { composerFacts, startFacts } = React.useContext(StartFactsContext);
  return (
    <View style={stylesheet.chosenFacts}>
      <StartAsRowFacts row={row} composerFacts={composerFacts} startFacts={startFacts} testID="start-as-chosen.facts" />
    </View>
  );
}

export type StartAsPickerProps = Readonly<{
  /** In order: a Project's own section first when there is one (`leads`), then Presets, ways of working, Crews and Roles. */
  sections: ReadonlyArray<StartAsSection>;
  /** Lifted out of their own sections into "Recent" while nothing is typed. */
  recent: ReadonlyArray<StartAsChoice>;
  selected: StartAsChoice | null;
  /** What the composer sets today (Machine, Folder, Permission); a row that sets one of them hides it. */
  composerFacts: ReadonlyArray<StartAsFact>;
  /** Everything the selected choice starts with, each value with its source; shown in that row's details. */
  startFacts?: ReadonlyArray<StartAsFact>;
  onChoose: (row: StartAsListRow) => void;
  onEditAll: () => void;
  /** Names the footer's edit link when it opens one kind ("Edit crews"). */
  editAllLabel?: string;
  /** More rows of a paged source, loaded at the end of the list. */
  pagination?: SelectionListProps['pagination'];
  useOwnAccount?: () => void;
  /** Pinned above the footer while it applies (a chosen Crew's "Keep running as a Bot"). */
  pinnedRow?: React.ReactNode;
  maxHeight: number;
  /** `sheet`: a phone sheet; rows open their details as a pushed step instead of a pane. */
  presentation?: 'popover' | 'sheet';
  /** A section of a page (the setup wizard) doesn't take the keyboard when the page opens. */
  inline?: boolean;
  onRequestClose: () => void;
}>;

function matchesQuery(row: StartAsListRow, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length === 0) return true;
  return [row.title, row.summary, row.tag, row.searchText].some(
    (text) =>
      typeof text === 'string' && text.toLocaleLowerCase().includes(needle),
  );
}

/**
 * Start as: one list of what a new Session can start as (Recent, Presets, Roles, Crews), its details beside it.
 * Rows come from their owners as `StartAsListRow`s; this body owns their look, search, selection and details.
 */
export function StartAsPicker(props: StartAsPickerProps) {
  const { theme } = useUnistyles();
  const styles = stylesheet;
  const pushStack = React.useContext(PhoneSheetPushContext);
  const sheet = props.presentation === 'sheet';
  const [detailRow, setDetailRow] = React.useState<StartAsListRow | null>(null);
  // A search shows its matches alone.
  const [searching, setSearching] = React.useState(false);
  const trackSearch = React.useCallback((query: string) => setSearching(query.trim().length > 0), []);
  const closeDetails = React.useCallback(() => setDetailRow(null), []);
  const { onChoose, onRequestClose } = props;
  const selectedKey = props.selected ? startAsChoiceKey(props.selected) : null;
  const choose = React.useCallback(
    (row: StartAsListRow) => {
      if (row.unavailable) return;
      // Choosing the chosen row again is done with it.
      if (row.keepsOpen && startAsChoiceKey(row) !== selectedKey) {
        onChoose(row);
        setDetailRow(null);
        return;
      }
      onChoose(row);
      onRequestClose();
    },
    [onChoose, onRequestClose, selectedKey],
  );

  const recentKeys = React.useMemo(
    () => props.recent.map(startAsChoiceKey),
    [props.recent],
  );
  const readyRows = React.useMemo(
    () =>
      new Map(
        props.sections.flatMap((section) =>
          section.source.status === 'ready'
            ? section.source.rows.map(
                (row: StartAsListRow) => [startAsChoiceKey(row), row] as const,
              )
            : [],
        ),
      ),
    [props.sections],
  );
  const leadingSet = React.useMemo(
    () =>
      new Set(
        props.sections.flatMap((section) =>
          section.leads && section.source.status === 'ready'
            ? section.source.rows.map(startAsChoiceKey)
            : [],
        ),
      ),
    [props.sections],
  );
  const recentRows = React.useMemo(
    () =>
      recentKeys
        .filter((key) => !leadingSet.has(key))
        .map((key) => readyRows.get(key))
        .filter((row): row is StartAsListRow => row !== undefined),
    [leadingSet, readyRows, recentKeys],
  );
  const recentSet = React.useMemo(
    () => new Set(recentRows.map(startAsChoiceKey)),
    [recentRows],
  );

  const presentOption = useStartAsRowOption();
  const toOption = React.useCallback(
    (row: StartAsListRow): SelectionListOption => ({
      ...presentOption(row),
      detailContent: () => <StartAsRowDetails row={row} />,
      ...(sheet
        ? {
            rightAccessory: (
              <HappierPressable
                testID={`start-as-row:${startAsChoiceKey(row)}:details`}
                accessibilityRole="button"
                accessibilityLabel={t('newSession.startAs.showDetails', {
                  title: row.title,
                })}
                onPress={() => setDetailRow(row)}
                style={styles.infoButton}
              >
                <Icon
                  name="info"
                  size={ICON_SIZE.md}
                  color={theme.colors.text.secondary}
                />
              </HappierPressable>
            ),
            rightAccessoryOutsidePressable: true,
            // Who is in the chosen Crew stands under its row.
            expandedContent: row.kind === 'crew' ? row.details.sections.map((section) => (
              <React.Fragment key={section.id}>{section.content}</React.Fragment>
            )) : undefined,
            expandedContentInset: 'text' as const,
          }
        : {}),
      onSelect: () => choose(row),
    }),
    [
      choose,
      sheet,
      styles,
      theme.colors.text.secondary,
      presentOption,
    ],
  );

  const rootStep = React.useMemo<SelectionListStep>(() => {
    const leading: SelectionListSectionDescriptor[] = [];
    const recent: SelectionListSectionDescriptor[] = [];
    const others: SelectionListSectionDescriptor[] = [];
    if (recentRows.length > 0) {
      recent.push({
        kind: 'static',
        id: RECENT_SECTION_ID,
        title: t('newSession.startAs.recent'),
        whileSearching: 'hide',
        options: recentRows.map(toOption),
      });
    }
    for (const section of props.sections) {
      const { source } = section;
      const sections = section.leads ? leading : others;
      if (source.status === 'ready') {
        if (source.rows.length === 0 && source.empty) {
          const empty = source.empty;
          sections.push({
            kind: 'static',
            id: section.id,
            title: section.title,
            description: section.description,
            whileSearching: 'hide',
            options: [
              {
                id: `${section.id}:empty`,
                label: empty.actionLabel,
                subtitle: empty.text,
                icon: (
                  <Icon
                    name="plus"
                    size={ICON_SIZE.md}
                    color={theme.colors.text.secondary}
                  />
                ),
                onSelect: () => {
                  empty.onAction();
                  onRequestClose();
                },
              },
            ],
          });
          continue;
        }
        const listed: ReadonlyArray<StartAsListRow> = source.rows;
        const rows = section.leads
          ? listed
          : listed.filter((row) => !leadingSet.has(startAsChoiceKey(row)));
        sections.push({
          kind: 'static',
          id: section.id,
          title: section.title,
          description: section.description,
          options: rows
            .filter((row) => !recentSet.has(startAsChoiceKey(row)))
            .map(toOption),
          // A search finds every row of the section, the recent ones included.
          filterOptions: (query) =>
            rows.filter((row) => matchesQuery(row, query)).map(toOption),
        });
        continue;
      }
      // The source says it is still loading or failed; the Retry on that line asks the source again.
      sections.push({
        kind: 'static',
        id: section.id,
        title: section.title,
        description: section.description,
        options: [],
        status:
          source.status === 'failed'
            ? {
                kind: 'failed',
                hint: source.message,
                retry: { label: t('common.retry'), onPress: source.retry },
              }
            : { kind: 'loading', skeletonRows: 2 },
      });
    }
    return {
      id: 'start-as',
      inputPlaceholder: t('newSession.startAs.search'),
      emptyStateLabel: t('newSession.startAs.noMatches'),
      sections: [...leading, ...recent, ...others],
    };
  }, [
    leadingSet,
    onRequestClose,
    props.sections,
    recentRows,
    recentSet,
    theme.colors.text.secondary,
    toOption,
  ]);

  const editAll = (
    <HappierPressable
      testID="start-as-edit-all"
      accessibilityRole="link"
      onPress={() => {
        props.onEditAll();
        onRequestClose();
      }}
    >
      <Text style={styles.footerLink}>{props.editAllLabel ?? t('newSession.startAs.editAll')}</Text>
    </HappierPressable>
  );

  const chosenRow = selectedKey === null ? undefined : readyRows.get(selectedKey);
  const { selected, composerFacts, startFacts } = props;
  const startFactsValue = React.useMemo(
    () => ({ selected, composerFacts, startFacts }),
    [selected, composerFacts, startFacts],
  );
  const details = detailRow ? (
    <View testID="start-as-details-step" style={styles.step}>
      <StartFactsContext.Provider value={startFactsValue}>
        <StartAsRowDetails row={detailRow} titled={false} />
      </StartFactsContext.Provider>
    </View>
  ) : null;
  const applyDetails = useEventCallback(() => {
    if (detailRow) choose(detailRow);
  });
  const editDetails = useEventCallback(() => {
    detailRow?.onEdit?.();
    onRequestClose();
  });
  // The sheet subscribes to its chrome, so keep its footer stable while the same row is open.
  const footer = React.useMemo(
    () => detailRow ? (
      <View style={styles.stepFooter}>
        {detailRow.onEdit ? (
          <HappierPressable
            testID="start-as-details.edit"
            accessibilityRole="link"
            onPress={editDetails}
          >
            <Text style={styles.footerLink}>
              {t('newSession.startAs.edit', { title: detailRow.title })}
            </Text>
          </HappierPressable>
        ) : (
          <View />
        )}
        <RoundButton
          testID="start-as-details.use"
          size="normal"
          title={detailRow.kind === 'way' ? detailRow.useLabel : t('newSession.startAs.use', { title: detailRow.title })}
          disabled={detailRow.unavailable !== undefined}
          onPress={applyDetails}
        />
      </View>
    ) : null,
    [detailRow, editDetails, applyDetails, styles],
  );
  // In a phone sheet the details are a pushed view (its band carries Back and the row's name); elsewhere a step.
  usePhoneSheetPush({
    stack: pushStack ?? NOOP_PUSH_STACK,
    open: pushStack !== null && detailRow !== null,
    title: detailRow?.title,
    footer,
    onRequestClose: closeDetails,
    render: () => details,
  });

  return (
    <View testID="start-as-picker">
      <View
        style={detailRow && pushStack === null ? HIDDEN_UNDER_STEP : undefined}
      >
        <StartFactsContext.Provider value={startFactsValue}>
          <SelectionList
            rootStep={rootStep}
            testID="start-as-list"
            maxHeight={props.maxHeight}
            heightBehavior="fixedToMaxHeight"
            autoFocusInputOnWeb={!props.inline}
            listAccessibilityLabel={t('newSession.wizardSection.startAs')}
            selectedOptionId={selectedKey}
            pagination={props.pagination}
            rowRules={false}
            {...(sheet ? {
              inputPlacement: 'searchField' as const,
              onChangeInputValue: trackSearch,
              bodyFooter: chosenRow && !searching ? <StartAsChosenFacts row={chosenRow} /> : undefined,
            } : { detailPane: START_AS_DETAIL_PANE })}
            pinnedRow={props.pinnedRow}
            footerAction={props.useOwnAccount ? (
              <View style={styles.recoveryFooter}>
                <HappierPressable
                  testID="start-as-use-own-account"
                  accessibilityRole="button"
                  onPress={() => {
                    onRequestClose();
                    props.useOwnAccount?.();
                  }}
                >
                  <Text style={styles.footerLink}>{t('newSession.startAs.useOwnAccount')}</Text>
                </HappierPressable>
                {editAll}
              </View>
            ) : editAll}
            onSelect={() => {}}
            onRequestClose={onRequestClose}
          />
        </StartFactsContext.Provider>
      </View>
      {detailRow && pushStack === null ? (
        <View style={[styles.localStep, { height: props.maxHeight }]}>
          <HappierPressable
            testID="start-as-details.back"
            accessibilityRole="button"
            onPress={closeDetails}
            style={styles.back}
          >
            <Icon
              name="arrow-left"
              size={ICON_SIZE.md}
              color={theme.colors.text.primary}
            />
            <Text style={styles.backText}>{detailRow.title}</Text>
          </HappierPressable>
          {details}
          <View style={styles.localFooter}>{footer}</View>
        </View>
      ) : null}
    </View>
  );
}

const NOOP_PUSH_STACK = Object.freeze({
  set: () => {},
  remove: () => {},
  back: () => {},
  getDismissHandler: () => undefined,
  subscribe: () => () => {},
  getChrome: () => null,
  getVersion: () => 0,
  getEntries: () => [],
});

const stylesheet = StyleSheet.create((theme) => ({
  infoButton: {
    padding: theme.space.s6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recoveryFooter: { gap: theme.space.s8 },
  footerLink: {
    ...Typography.variant('body', 'medium'),
    color: theme.colors.text.primary,
  },
  chosenFacts: {
    marginTop: theme.space.s8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
    paddingHorizontal: theme.space.s16,
    paddingTop: theme.space.s16,
    paddingBottom: theme.space.s16,
  },
  localStep: {
    gap: theme.space.s4,
  },
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s10,
  },
  backText: {
    ...Typography.variant('heading'),
    color: theme.colors.text.primary,
  },
  step: {
    flex: 1,
    minHeight: 0,
  },
  stepFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
  },
  localFooter: {
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
}));
