import { memo, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import {
  Button,
  Heading,
  HappierStatusDot,
  Row,
  Select,
  Stack,
  SurfaceState,
  Text,
  usePluginTheme,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';
import {
  HappierFilterChip,
  HappierPressable,
} from '@happier-dev/plugin-ui/components';
import {
  canRescheduleSocialPost,
  formatSocialDate,
  formatSocialMonthDay,
  formatSocialMonthYear,
  formatSocialWeekday,
  projectSocialCalendar,
  shiftSocialCalendarAnchor,
  socialCalendarRange,
  socialNetworksOf,
  type SocialAccountFacts,
  type SocialCalendarDay,
  type SocialCalendarEntry,
  type SocialCalendarStatus,
  type SocialCalendarView,
  type SocialNetwork,
  type SocialPublishedPost,
  type SocialQueuedPost,
} from '../model.js';
import type { SocialNetworkMark } from './PostDetail.js';
import type { ScheduledCalendarRange } from '../../postRecords.js';
import {
  networkLabelForAccounts,
  networkName,
  timeWords,
  type SocialClock,
  type SocialTranslate,
} from './postWords.js';

export type SocialCalendarProps = Readonly<{
  accounts: readonly SocialAccountFacts[];
  queue: readonly SocialQueuedPost[];
  published: readonly SocialPublishedPost[];
  clock: SocialClock;
  networkMark: SocialNetworkMark;
  narrow: boolean;
  /** The post the person pressed, opened in the page's detail (reschedule lives there). */
  selectedKey: string | null;
  onOpen: (entry: SocialCalendarEntry) => void;
  onProposeDate?: (entry: SocialCalendarEntry, day: string) => void;
  onRangeChange?: (range: ScheduledCalendarRange) => void;
  historyState?: ReactNode;
  initialView?: SocialCalendarView;
}>;

/** A month cell shows this many posts, then "+N more" (the day's agenda lists them all). */
const MONTH_CELL_POSTS = 3;
const STATUSES: readonly SocialCalendarStatus[] = [
  'published',
  'scheduled',
  'needsYou',
  'failed',
];

function statusWord(t: SocialTranslate, status: SocialCalendarStatus): string {
  switch (status) {
    case 'published':
      return t('plugins.social.calendar.status.published', 'Published');
    case 'scheduled':
      return t('plugins.social.calendar.status.scheduled', 'Scheduled');
    case 'needsYou':
      return t('plugins.social.queue.group.needsYou', 'Needs you');
    case 'failed':
      return t('plugins.social.calendar.status.failed', 'Failed');
  }
}

/** Colour speaks only for what needs the person: amber needs you, rose failed; published and scheduled stay ink. */
function useStatusInk() {
  const theme = usePluginTheme();
  return (status: SocialCalendarStatus) =>
    status === 'needsYou'
      ? theme.colors.warning
      : status === 'failed'
        ? theme.colors.danger
        : status === 'published'
          ? theme.colors.text
          : theme.colors.mutedText;
}

function periodTitle(
  view: SocialCalendarView,
  days: readonly SocialCalendarDay[],
  anchor: number,
  clock: SocialClock,
): string {
  if (view === 'month') {
    return formatSocialMonthYear(anchor, clock.locale, clock.timeZone);
  }
  const first = days[0]!;
  const last = days.at(-1)!;
  const day = (date: string) =>
    formatSocialMonthDay(Date.parse(`${date}T12:00:00Z`), clock.locale, 'UTC');
  return `${day(first.date)} – ${day(last.date)}`;
}

function dayTitle(date: string, clock: SocialClock): string {
  return formatSocialDate(Date.parse(`${date}T12:00:00Z`), clock.locale, 'UTC');
}

const calendarDragType = 'application/x-happier-social-calendar-post';

type CalendarDrag = Readonly<{
  canDrag: (entry: SocialCalendarEntry) => boolean;
  propose: (key: string, day: string) => void;
}>;

function CalendarDropDay({ day, drag, children }: { day: SocialCalendarDay; drag?: CalendarDrag; children: ReactElement }) {
  if (!drag || day.past) return children;
  return <div style={{ display: 'contents' }} onDragOver={event => {
    if (event.dataTransfer.types.includes(calendarDragType)) event.preventDefault();
  }} onDrop={event => {
    const key = event.dataTransfer.getData(calendarDragType);
    if (!key) return;
    event.preventDefault();
    drag.propose(key, day.date);
  }}>{children}</div>;
}

/** One post on the grid: its state dot, its network mark, the time and the first words; pressing it opens the post. */
const PostPill = memo(function PostPill(
  props: Readonly<{
    entry: SocialCalendarEntry;
    clock: SocialClock;
    mark: SocialNetworkMark;
    selected: boolean;
    onOpen: (entry: SocialCalendarEntry) => void;
    draggable?: boolean;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const ink = useStatusInk();
  const { entry } = props;
  const time = timeWords(entry.at, props.clock);
  const pill = (
    <HappierPressable
      accessibilityRole="button"
      accessibilityLabel={`${statusWord(t, entry.status)}: ${networkName(entry.account.network, entry.account.networkLabel)}, ${time}, ${entry.text}`}
      onPress={() => props.onOpen(entry)}
      testID={`social.calendar.entry.${entry.key}`}
      style={{
        gap: 2,
        paddingHorizontal: 6,
        paddingVertical: 4,
        borderRadius: theme.radii.control,
        borderWidth: 1,
        borderColor: props.selected ? theme.colors.text : theme.colors.divider,
        backgroundColor: props.selected ? theme.colors.control : 'transparent',
      }}
    >
      <Row gap="xsmall" align="center">
        <HappierStatusDot color={ink(entry.status)} size={6} />
        {props.mark(entry.account.network, entry.account.networkLabel)}
        <Text variant="meta" tone="secondary" value={time} />
      </Row>
      <Text variant="meta" numberOfLines={1} value={entry.text} />
    </HappierPressable>
  );
  return props.draggable ? <div draggable onDragStart={event => {
    event.dataTransfer.setData(calendarDragType, entry.key);
  }}>{pill}</div> : pill;
});

function MonthGrid(
  props: Readonly<{
    days: readonly SocialCalendarDay[];
    entries: ReadonlyMap<string, readonly SocialCalendarEntry[]>;
    clock: SocialClock;
    mark: SocialNetworkMark;
    selectedKey: string | null;
    onOpen: (entry: SocialCalendarEntry) => void;
    drag?: CalendarDrag;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const weeks = useMemo(() => {
    const grouped: SocialCalendarDay[][] = [];
    props.days.forEach((day, index) => {
      if (index % 7 === 0) grouped.push([]);
      grouped.at(-1)!.push(day);
    });
    return grouped;
  }, [props.days]);
  const weekdays = useMemo(
    () =>
      props.days
        .slice(0, 7)
        .map((day) =>
          formatSocialWeekday(
            Date.parse(`${day.date}T12:00:00Z`),
            props.clock.locale,
            'UTC',
          ),
        ),
    [props.clock.locale, props.days],
  );
  return (
    <Stack testID="social.calendar.month">
      <Row>
        {weekdays.map((name) => (
          <Stack
            key={name}
            grow
            style={{ flexBasis: 0, paddingHorizontal: 8, paddingVertical: 6 }}
          >
            <Text variant="meta" tone="secondary" value={name} />
          </Stack>
        ))}
      </Row>
      {weeks.map((week) => (
        <Row
          key={week[0]!.date}
          style={{ borderTopWidth: 1, borderTopColor: theme.colors.divider }}
        >
          {week.map((day, index) => {
            const posts = props.entries.get(day.date) ?? [];
            const more = posts.length - MONTH_CELL_POSTS;
            return (
              <CalendarDropDay key={day.date} day={day} drag={props.drag}><Stack
                grow
                gap="xsmall"
                testID={`social.calendar.day.${day.date}`}
                style={{
                  flexBasis: 0,
                  minHeight: 112,
                  minWidth: 0,
                  padding: 6,
                  borderLeftWidth: index === 0 ? 0 : 1,
                  borderLeftColor: theme.colors.divider,
                  opacity: day.inPeriod ? 1 : 0.55,
                }}
              >
                <Text
                  variant="meta"
                  emphasis={day.today ? 'semiBold' : undefined}
                  tone={day.today ? 'neutral' : 'secondary'}
                  value={
                    day.today
                      ? t('plugins.social.calendar.today.day', 'Today {day}', {
                          day: day.dayOfMonth,
                        })
                      : String(day.dayOfMonth)
                  }
                />
                {posts.slice(0, MONTH_CELL_POSTS).map((entry) => (
                  <PostPill
                    key={entry.key}
                    entry={entry}
                    clock={props.clock}
                    mark={props.mark}
                    selected={entry.key === props.selectedKey}
                    onOpen={props.onOpen}
                    draggable={props.drag?.canDrag(entry)}
                  />
                ))}
                {more > 0 ? (
                  <Text
                    variant="meta"
                    tone="secondary"
                    value={t('plugins.social.calendar.more', '+{count} more', {
                      count: more,
                    })}
                  />
                ) : null}
              </Stack></CalendarDropDay>
            );
          })}
        </Row>
      ))}
    </Stack>
  );
}

/** A week across, one column per day with its posts in time order: the agenda the person scans and moves. */
function WeekColumns(
  props: Readonly<{
    days: readonly SocialCalendarDay[];
    entries: ReadonlyMap<string, readonly SocialCalendarEntry[]>;
    clock: SocialClock;
    mark: SocialNetworkMark;
    selectedKey: string | null;
    onOpen: (entry: SocialCalendarEntry) => void;
    drag?: CalendarDrag;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  return (
    <Row testID="social.calendar.week" align="flex-start">
      {props.days.map((day, index) => {
        const posts = props.entries.get(day.date) ?? [];
        return (
          <CalendarDropDay key={day.date} day={day} drag={props.drag}><Stack
            grow
            gap="xsmall"
            testID={`social.calendar.day.${day.date}`}
            style={{
              flexBasis: 0,
              minWidth: 0,
              minHeight: 240,
              padding: 8,
              borderLeftWidth: index === 0 ? 0 : 1,
              borderLeftColor: theme.colors.divider,
            }}
          >
            <Text
              variant="meta"
              emphasis={day.today ? 'semiBold' : undefined}
              tone={day.today ? 'neutral' : 'secondary'}
              value={
                day.today
                  ? t('plugins.social.calendar.today.title', 'Today · {day}', {
                      day: dayTitle(day.date, props.clock),
                    })
                  : dayTitle(day.date, props.clock)
              }
            />
            {posts.map((entry) => (
              <PostPill
                key={entry.key}
                entry={entry}
                clock={props.clock}
                mark={props.mark}
                selected={entry.key === props.selectedKey}
                onOpen={props.onOpen}
                draggable={props.drag?.canDrag(entry)}
              />
            ))}
          </Stack></CalendarDropDay>
        );
      })}
    </Row>
  );
}

/** A phone's calendar: the days that have posts, each with its posts as rows; nothing is squeezed into a grid. */
function Agenda(
  props: Readonly<{
    days: readonly SocialCalendarDay[];
    entries: ReadonlyMap<string, readonly SocialCalendarEntry[]>;
    clock: SocialClock;
    mark: SocialNetworkMark;
    selectedKey: string | null;
    onOpen: (entry: SocialCalendarEntry) => void;
  }>,
): ReactElement {
  const t = usePluginTranslation();
  const days = props.days.filter(
    (day) => day.inPeriod && (props.entries.get(day.date)?.length ?? 0) > 0,
  );
  return (
    <Stack gap="medium" testID="social.calendar.agenda">
      {days.map((day) => (
        <Stack
          key={day.date}
          gap="xsmall"
          testID={`social.calendar.day.${day.date}`}
        >
          <Text
            variant="meta"
            emphasis="semiBold"
            value={
              day.today
                ? t('plugins.social.calendar.today.title', 'Today · {day}', {
                    day: dayTitle(day.date, props.clock),
                  })
                : dayTitle(day.date, props.clock)
            }
          />
          {props.entries.get(day.date)!.map((entry) => (
            <PostPill
              key={entry.key}
              entry={entry}
              clock={props.clock}
              mark={props.mark}
              selected={entry.key === props.selectedKey}
              onOpen={props.onOpen}
            />
          ))}
        </Stack>
      ))}
    </Stack>
  );
}

/**
 * Posts → Calendar: Month and Week show the queue and receipts for their visible days. The page reads those dates
 * and opens a post in the same detail editor as the Queue.
 */
export function SocialCalendar(props: SocialCalendarProps): ReactElement {
  const t = usePluginTranslation();
  const theme = usePluginTheme();
  const ink = useStatusInk();
  const { platform } = useSurfaceContext();
  const { clock } = props;
  const [view, setView] = useState<SocialCalendarView>(
    props.initialView ?? 'month',
  );
  const [anchor, setAnchor] = useState(clock.now);
  const [networks, setNetworks] = useState<readonly SocialNetwork[] | null>(
    null,
  );
  const range = useMemo(
    () => socialCalendarRange(view, anchor, clock.timeZone, clock.now),
    [anchor, clock.now, clock.timeZone, view],
  );
  const { onRangeChange } = props;
  const fromDay = range.days[0]!.date;
  const throughDay = range.days[range.days.length - 1]!.date;
  useEffect(() => onRangeChange?.({ fromDay, throughDay, timeZone: clock.timeZone }),
    [clock.timeZone, fromDay, onRangeChange, throughDay]);
  const entries = useMemo(
    () =>
      projectSocialCalendar({
        queue: props.queue,
        published: props.published,
        range,
        networks,
        timeZone: clock.timeZone,
      }),
    [clock.timeZone, networks, props.published, props.queue, range],
  );
  const available = useMemo(
    () => socialNetworksOf(props.accounts),
    [props.accounts],
  );
  const toggle = (network: SocialNetwork) =>
    setNetworks((current) => {
      const next =
        current === null
          ? [network]
          : current.includes(network)
            ? current.filter((value) => value !== network)
            : [...current, network];
      return next.length === 0 ? null : next;
    });
  const total = [...entries.values()].reduce(
    (count, list) => count + list.length,
    0,
  );
  const { onProposeDate } = props;
  const draggablePosts = useMemo(() => new Set(props.queue.filter(canRescheduleSocialPost).map(post => post.id)), [props.queue]);
  const drag: CalendarDrag | undefined = platform === 'web' && !props.narrow && onProposeDate ? {
    canDrag: entry => entry.kind === 'queued' && draggablePosts.has(entry.postId),
    propose: (key, day) => {
      for (const posts of entries.values()) {
        const entry = posts.find(post => post.key === key && post.kind === 'queued' && draggablePosts.has(post.postId));
        if (entry) { onProposeDate(entry, day); return; }
      }
    },
  } : undefined;
  const grid = {
    days: range.days,
    entries,
    clock,
    mark: props.networkMark,
    selectedKey: props.selectedKey,
    onOpen: props.onOpen,
    drag,
  };
  const previous =
    view === 'month'
      ? t('plugins.social.calendar.previousMonth', 'Previous month')
      : t('plugins.social.calendar.previousWeek', 'Previous week');
  const next =
    view === 'month'
      ? t('plugins.social.calendar.nextMonth', 'Next month')
      : t('plugins.social.calendar.nextWeek', 'Next week');
  return (
    <Stack gap="medium" testID="social.calendar">
      <Row gap="small" align="center" wrap>
        <Button
          title={'‹'}
          accessibilityLabel={previous}
          variant="plain"
          size="small"
          onPress={() =>
            setAnchor(
              shiftSocialCalendarAnchor(view, anchor, -1, clock.timeZone),
            )
          }
          testID="social.calendar.previous"
        />
        <Heading level={3} testID="social.calendar.title">
          {periodTitle(view, range.days, anchor, clock)}
        </Heading>
        <Button
          title={'›'}
          accessibilityLabel={next}
          variant="plain"
          size="small"
          onPress={() =>
            setAnchor(
              shiftSocialCalendarAnchor(view, anchor, 1, clock.timeZone),
            )
          }
          testID="social.calendar.next"
        />
        <Button
          title={t('plugins.social.calendar.today', 'Today')}
          variant="secondary"
          size="small"
          onPress={() => setAnchor(clock.now)}
          testID="social.calendar.today"
        />
        <Stack grow />
        <Select
          label={t('plugins.social.calendar.view', 'Calendar view')}
          presentation="segmented"
          options={[
            {
              value: 'month',
              label: t('plugins.social.calendar.month', 'Month'),
            },
            { value: 'week', label: t('plugins.social.calendar.week', 'Week') },
          ]}
          value={view}
          onChange={(value) => {
            if (value === 'month' || value === 'week') setView(value);
          }}
          testID="social.calendar.view"
        />
      </Row>
      {available.length > 1 ? (
        <Row
          gap="xsmall"
          wrap
          testID="social.calendar.networks"
        >
          {available.map((network) => {
            const selected = networks?.includes(network) ?? false;
            const label = networkLabelForAccounts(network, props.accounts);
            const name = networkName(network, label);
            return (
              <HappierFilterChip
                key={network}
                gap={theme.spacing.xsmall}
                selected={selected}
                accessibilityRole="button"
                accessibilityLabel={name}

                onPress={() => toggle(network)}
                testID={`social.calendar.network.${network}`}
                style={{
                  borderColor: theme.colors.divider,
                  backgroundColor: selected
                    ? theme.colors.control
                    : 'transparent',
                }}
              >
                {props.networkMark(network, label)}
                {label === undefined ? (
                  <Text variant="meta" tone="neutral" value={name} />
                ) : null}
              </HappierFilterChip>
            );
          })}
        </Row>
      ) : null}
      {props.historyState ?? (props.narrow ? (
        total === 0 ? null : (
          <Agenda {...grid} />
        )
      ) : view === 'month' ? (
        <MonthGrid {...grid} />
      ) : (
        <WeekColumns {...grid} />
      ))}
      {!props.historyState && total === 0 ? (
        <SurfaceState
          kind="empty"
          placement="start"
          title={
            view === 'month'
              ? t('plugins.social.calendar.empty.month', 'Nothing this month')
              : t('plugins.social.calendar.empty.week', 'Nothing this week')
          }
          description={
            networks === null
              ? t(
                  'plugins.social.calendar.empty.description',
                  'Scheduled and published posts appear on the day they go out.',
                )
              : t(
                  'plugins.social.calendar.empty.filtered',
                  'No posts on {networks} here. Choose another network or period.',
                  { networks: networks.map(network => networkName(network, networkLabelForAccounts(network, props.accounts))).join(', ') },
                )
          }
          testID="social.calendar.empty"
        />
      ) : null}
      {props.narrow ? null : (
        <Row gap="medium" wrap align="center" testID="social.calendar.legend">
          {STATUSES.map((status) => (
            <Row key={status} gap="xsmall" align="center">
              <HappierStatusDot color={ink(status)} size={6} />
              <Text
                variant="meta"
                tone="secondary"
                value={statusWord(t, status)}
              />
            </Row>
          ))}
          <Stack grow />
          <Text
            variant="meta"
            tone="secondary"
            value={t(
              'plugins.social.calendar.hint',
              'Press a post to open it and reschedule.',
            )}
          />
        </Row>
      )}
    </Stack>
  );
}
