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
import { t } from '@/text';

import { StartAsDetailsBody } from './StartAsDetails';
import { useStartAsRowOption } from './useStartAsRowOption';
import {
  startAsChoiceKey,
  type StartAsChoice,
  type StartAsFact,
  type StartAsRow,
  type StartAsSection,
} from './startAsPickerTypes';

/** The list and, beside it, what the highlighted row starts (lab `startAs:ext`); narrower, the list stands alone. */
const START_AS_DETAIL_PANE = Object.freeze({
  minListWidthPx: 400,
  widthPx: 360,
});
const HIDDEN_UNDER_STEP = Object.freeze({ display: 'none' as const });
const RECENT_SECTION_ID = 'recent';
const ComposerFactsContext = React.createContext<ReadonlyArray<StartAsFact>>([]);

function StartAsPaneDetails({ row }: Readonly<{ row: StartAsRow }>) {
  const composerFacts = React.useContext(ComposerFactsContext);
  return <StartAsDetailsBody row={row} composerFacts={composerFacts} />;
}

export type StartAsPickerProps = Readonly<{
  /** In order: a Project's own section first when there is one (`leads`), then Presets, Crews and Roles. */
  sections: ReadonlyArray<StartAsSection>;
  /** Lifted out of their own sections into "Recent" while nothing is typed. */
  recent: ReadonlyArray<StartAsChoice>;
  selected: StartAsChoice | null;
  /** What the composer sets today (Machine, Folder, Permission); a row that sets one of them hides it. */
  composerFacts: ReadonlyArray<StartAsFact>;
  onChoose: (row: StartAsRow) => void;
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
  onRequestClose: () => void;
}>;

function matchesQuery(row: StartAsRow, query: string): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (needle.length === 0) return true;
  return [row.title, row.summary, row.tag, row.searchText].some(
    (text) =>
      typeof text === 'string' && text.toLocaleLowerCase().includes(needle),
  );
}

/**
 * Start as: one list of what a new Session can start as (Recent, Presets, Roles, Crews), its details beside it.
 * Rows come from their owners as `StartAsRow`s; this body owns their look, search, selection and details.
 */
export function StartAsPicker(props: StartAsPickerProps) {
  const { theme } = useUnistyles();
  const styles = stylesheet;
  const pushStack = React.useContext(PhoneSheetPushContext);
  const sheet = props.presentation === 'sheet';
  const [detailRow, setDetailRow] = React.useState<StartAsRow | null>(null);
  const closeDetails = React.useCallback(() => setDetailRow(null), []);
  const { onChoose, onRequestClose } = props;
  const selectedKey = props.selected ? startAsChoiceKey(props.selected) : null;
  const choose = React.useCallback(
    (row: StartAsRow) => {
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
                (row) => [startAsChoiceKey(row), row] as const,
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
        .filter((row): row is StartAsRow => row !== undefined),
    [leadingSet, readyRows, recentKeys],
  );
  const recentSet = React.useMemo(
    () => new Set(recentRows.map(startAsChoiceKey)),
    [recentRows],
  );

  const presentOption = useStartAsRowOption();
  const toOption = React.useCallback(
    (row: StartAsRow): SelectionListOption => ({
      ...presentOption(row),
      detailContent: () => <StartAsPaneDetails row={row} />,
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
        const rows = section.leads
          ? source.rows
          : source.rows.filter((row) => !leadingSet.has(startAsChoiceKey(row)));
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

  const details = detailRow ? (
    <StartAsDetailsStep
      row={detailRow}
      composerFacts={props.composerFacts}
      onUse={() => choose(detailRow)}
      onEdit={
        detailRow.onEdit
          ? () => {
              detailRow.onEdit?.();
              onRequestClose();
            }
          : undefined
      }
    />
  ) : null;
  // In a phone sheet the details are a pushed view (its band carries Back and the row's name); elsewhere a step.
  usePhoneSheetPush({
    stack: pushStack ?? NOOP_PUSH_STACK,
    open: pushStack !== null && detailRow !== null,
    title: detailRow?.title,
    onRequestClose: closeDetails,
    render: () => details,
  });

  return (
    <View testID="start-as-picker">
      <View
        style={detailRow && pushStack === null ? HIDDEN_UNDER_STEP : undefined}
      >
        <ComposerFactsContext.Provider value={props.composerFacts}>
          <SelectionList
            rootStep={rootStep}
            testID="start-as-list"
            maxHeight={props.maxHeight}
            heightBehavior="fixedToMaxHeight"
            autoFocusInputOnWeb
            listAccessibilityLabel={t('newSession.wizardSection.startAs')}
            selectedOptionId={selectedKey}
            pagination={props.pagination}
            {...(sheet ? {} : { detailPane: START_AS_DETAIL_PANE })}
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
        </ComposerFactsContext.Provider>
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
        </View>
      ) : null}
    </View>
  );
}

/** The phone details step: the same details body, then "Edit …" and the one primary, "Use …". */
function StartAsDetailsStep(
  props: Readonly<{
    row: StartAsRow;
    composerFacts: ReadonlyArray<StartAsFact>;
    onUse: () => void;
    onEdit?: () => void;
  }>,
) {
  const styles = stylesheet;
  return (
    <View testID="start-as-details-step" style={styles.step}>
      <View style={styles.stepBody}>
        <StartAsDetailsBody
          row={props.row}
          composerFacts={props.composerFacts}
        />
      </View>
      <View style={styles.stepFooter}>
        {props.onEdit ? (
          <HappierPressable
            testID="start-as-details.edit"
            accessibilityRole="link"
            onPress={props.onEdit}
          >
            <Text style={styles.footerLink}>
              {t('newSession.startAs.edit', { title: props.row.title })}
            </Text>
          </HappierPressable>
        ) : (
          <View />
        )}
        <RoundButton
          testID="start-as-details.use"
          size="normal"
          title={t('newSession.startAs.use', { title: props.row.title })}
          disabled={props.row.unavailable !== undefined}
          onPress={props.onUse}
        />
      </View>
    </View>
  );
}

const NOOP_PUSH_STACK = Object.freeze({
  set: () => {},
  remove: () => {},
  back: () => {},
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
  stepBody: {
    flex: 1,
    minHeight: 0,
  },
  stepFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
}));
