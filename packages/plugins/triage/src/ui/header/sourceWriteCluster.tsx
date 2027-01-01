import * as React from 'react';
import {
  Action,
  Button,
  Icon,
  Menu,
  Popover,
  Row,
  Stack,
  Text,
  usePluginTranslation,
  useSurfaceContext,
  type IconName,
  type HappierTone,
  type MenuGroup,
  type MenuItem,
} from '@happier-dev/plugin-ui';
import { TriageSourceReadFailureDetails, type TriageDetailPrimaryWriteV1 } from '@happier-dev/triage-sources/ui';
import { useTriagePluralCount } from '../pluralCount.js';
import { formatTriageDateTime } from '../triageIntlCache.js';

const TIME_SHORT_OPTIONS: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
const MONTH_DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

import {
  presentTriageMergeReadinessV1,
  type TriageMergeReadinessV1,
  type TriageReadinessCountV1,
  type TriageReadinessRowStateV1,
  type TriageReadinessRowV1,
} from './mergeReadiness.js';

/**
 * The source's own write in the entry header (plan 06, lab 'forge-ci/b4'): Merge with the one line that says what
 * still blocks it, the requirements it opens, Merge's alternatives, and the native queue and auto-merge states.
 *
 * The source prepares its original operands and interprets settlement; the host owns each Action press and its
 * confirmation. Navigation-only offers keep their source callback. A write without merge status (Mark ready) is one plain button.
 */

const ROW_GLYPH: Readonly<
  Record<
    TriageReadinessRowStateV1,
    Readonly<{ icon: IconName; tone: HappierTone }>
  >
> = Object.freeze({
  met: { icon: 'done', tone: 'success' },
  failed: { icon: 'failure', tone: 'danger' },
  needed: { icon: 'attention', tone: 'attention' },
  waiting: { icon: 'waiting', tone: 'secondary' },
  unknown: { icon: 'info', tone: 'muted' },
});

export function createTriageSourceWriteMenuItem(
  write: TriageDetailPrimaryWriteV1,
  item: MenuItem,
  methodId?: string,
): MenuItem {
  if (item.disabled || write.actionRef === undefined) return item;
  const controller = write.controllerFor?.(methodId);
  if (controller === undefined) return { ...item, disabled: true };
  return {
    ...item,
    action: {
      action: write.actionRef,
      ...(write.signal === undefined ? {} : { signal: write.signal }),
      prepare: (_id, options) => controller.prepare(options),
      onSettled: async (execution) => {
        await controller.onSettled(execution);
        // The source write's settlement supplies the header's feedback line.
        return true;
      },
    },
  };
}

/** A native state line (the merge queue, auto-merge) stands where the write's button would, and says its own state. */
export function triageSourceWriteReplacedByNativeStateV1(
  write: TriageDetailPrimaryWriteV1,
): boolean {
  return write.id === 'dequeue' || write.alternatives?.some((alternative) => alternative.id === 'cancelAutoMerge') === true;
}

function ReadinessRows({
  rows,
}: Readonly<{ rows: readonly TriageReadinessRowV1[] }>): React.ReactElement {
  const { locale } = useSurfaceContext();
  const today = new Date().toDateString();
  return (
    <Stack gap="none">
      {rows.map((row) => {
        const glyph = ROW_GLYPH[row.state];
        const at = row.atMs === undefined ? null : new Date(row.atMs);
        return (
          <Row key={row.id} gap="small" align="center" style={ROW_STYLE}>
            <Icon name={glyph.icon} size="small" tone={glyph.tone} />
            <Stack style={ROW_TEXT_STYLE}>
              <Text variant="body" value={row.title} />
              {row.detail === undefined ? null : <Text variant="meta" tone="secondary" value={row.detail} />}
            </Stack>
            {at === null ? null : <Text variant="meta" tone="secondary" value={at.toDateString() === today
              ? formatTriageDateTime(locale, 'timeShort', TIME_SHORT_OPTIONS, at)
              : formatTriageDateTime(locale, 'monthDayShort', MONTH_DAY_OPTIONS, at)} />}
          </Row>
        );
      })}
    </Stack>
  );
}

function ReadinessLine({
  view,
  source,
  foot,
}: Readonly<{
  view: TriageMergeReadinessV1;
  source: string;
  /** The step that answers what is left, at the end of what it opens. */
  foot?: (close: () => void) => React.ReactNode;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const [open, setOpen] = React.useState(false);
  const line = view.line;
  if (line === null) return null;
  const spoken =
    line.detail === null ? line.words : `${line.words}, ${line.detail}`;
  const checked =
    view.checkedAtMs === null
      ? null
      : formatTriageDateTime(locale, 'timeShort', TIME_SHORT_OPTIONS, view.checkedAtMs);
  const footer =
    view.stale && checked !== null
      ? text(
          'plugins.triage.surface.merge.footer.stale',
          'As of {time} · {source} couldn’t be reached just now',
          { time: checked, source },
        )
      : text('plugins.triage.surface.merge.footer', 'What {source} reports for this pull request', {
          source,
        });
  const step = foot?.(() => { setOpen(false); }) ?? null;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={line.words}
      triggerAppearance="status"
      triggerTextTone={line.tone}
      triggerTextVariant="body"
      {...(line.detail === null ? {} : { triggerDetail: line.detail })}
      {...(line.marks.length === 0 ? {} : { triggerMarks: line.marks })}
      triggerAccessibilityLabel={text(
        'plugins.triage.surface.merge.line.label',
        'Merge readiness: {state}',
        { state: spoken },
      )}
      contentAccessibilityLabel={view.head}
      floatingRole="panel"
      placement="bottom"
      // The content says its own head on a phone too, so the sheet only takes it as its name.
      sheet={{ title: view.head, header: 'none', ...(step === null ? {} : { footer: step }) }}
    >
      <Stack gap="small" style={POPOVER_STYLE}>
        <Stack gap="xsmall">
          <Text variant="heading" value={view.head} />
          {view.sub === null ? null : (
            <Text variant="meta" tone="secondary" value={view.sub} />
          )}
        </Stack>
        {view.rows.length === 0 ? null : <ReadinessRows rows={view.rows} />}
        {view.checksFailure === null ? null : <TriageSourceReadFailureDetails failures={[view.checksFailure]} />}
        <Text variant="meta" tone="secondary" value={footer} />
      </Stack>
    </Popover>
  );
}

const READINESS_LINE_STYLE_V1 = { marginLeft: -6 } as const;
/** Its marks on the text edge itself, taking back the quiet trigger's own padding. */
const READINESS_LINE_FLUSH_STYLE_V1 = { marginLeft: -14 } as const;

/** The line that says what is left before a merge, where the entry shows it apart from Merge itself. */
export function TriageMergeReadinessLine({ write, sourceLabel, foot, flush = false }: Readonly<{
  write: TriageDetailPrimaryWriteV1;
  sourceLabel?: string | undefined;
  foot?: (close: () => void) => React.ReactNode;
  /** On a phone the line starts exactly where the facts above it do. */
  flush?: boolean;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  const source = sourceLabel ?? text('plugins.triage.surface.merge.sourceFallback', 'the source');
  const view = presentTriageMergeReadinessV1(write, text, count, source);
  // At its own width from the start of the facts.
  return view === null ? null : <Row align="center" style={flush ? READINESS_LINE_FLUSH_STYLE_V1 : READINESS_LINE_STYLE_V1}><ReadinessLine view={view} source={source} foot={foot} /></Row>;
}

/** One alternative row, or one group of method rows when the alternative asks how to merge. */
function alternativeEntries(
  write: TriageDetailPrimaryWriteV1,
  text: ReturnType<typeof usePluginTranslation>,
  source: string,
) {
  const items: MenuItem[] = [];
  const groups: MenuGroup[] = [];
  const runs = new Map<string, () => void>();
  for (const alternative of write.alternatives ?? []) {
    if (alternative.id === 'cancelAutoMerge') continue;
    const destructive = alternative.id === 'withoutWaiting';
    const subtitle = destructive
      ? text(
          'plugins.triage.surface.merge.withoutWaiting.subtitle',
          '{source} reports you may do this on this pull request',
          { source },
        )
      : alternative.id === 'enableAutoMerge'
        ? text(
            'plugins.triage.surface.merge.autoMerge.subtitle',
            '{source} merges it once the requirements are met',
            { source },
          )
        : undefined;
    const blocked = alternative.pending || alternative.disabledReason !== null;
    const methods = alternative.methods;
    if (methods !== undefined && methods.length > 1 && !blocked) {
      groups.push({
        id: alternative.id ?? alternative.title,
        accessibilityLabel: alternative.title,
        items: methods.map((method) => {
          const id = `${alternative.id ?? alternative.title}:${method.id}`;
          runs.set(id, () => {
            void alternative.execute(method.id);
          });
          return {
            id,
            label: method.title,
            ...(destructive ? { destructive: true } : {}),
          };
        }),
      });
      continue;
    }
    const id = alternative.id ?? alternative.title;
    const only = methods?.length === 1 ? methods[0] : undefined;
    runs.set(id, () => {
      void (only === undefined
        ? alternative.execute()
        : alternative.execute(only.id));
    });
    items.push({
      id,
      label: destructive ? `${alternative.title}…` : alternative.title,
      ...(destructive ? { destructive: true } : {}),
      ...(blocked
        ? { disabled: true, subtitle: alternative.disabledReason ?? undefined }
        : subtitle === undefined
          ? {}
          : { subtitle }),
    });
  }
  return { items, groups, runs };
}

/**
 * Merge's alternatives (merge without waiting, auto-merge, a method choice) as menu content. The one owner of what
 * they are, what they run and why bypassing is unavailable; the header folds them into its one ⋯, and a card
 * without its own menu draws them behind `MergeChoices`.
 */
export type TriageMergeChoicesV1 = Readonly<{
  label: string;
  items: readonly MenuItem[];
  /**
   * What the source says about merging (its head sentence, then each requirement), as quiet rows that lead the
   * action row's ⋯ when the row has no room for the readiness line (lab c7 keeps the header to one row). Empty
   * when the write carries no merge status.
   */
  readinessItems: readonly MenuItem[];
  groups: readonly MenuGroup[];
  run: (id: string) => boolean;
  /** The menu sheet's title: refused until requirements are met, or the choices' own name. */
  sheetTitle: string;
  explanation: React.ReactElement | null;
}>;

/** A choice about the merge, not a press: its menu stays open and shows the new state. */
export const TRIAGE_MERGE_MESSAGE_ITEM_ID_V1 = 'triage-merge-message';

export function useTriageMergeChoicesV1(
  write: TriageDetailPrimaryWriteV1 | undefined,
  sourceLabel: string | undefined,
  placement: 'own' | 'host' = 'host',
): TriageMergeChoicesV1 | null {
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  if (write === undefined) return null;
  // A native state line (auto-merge on, queued) replaces Merge and its alternatives.
  if (write.id === 'dequeue' || write.alternatives?.some((alternative) => alternative.id === 'cancelAutoMerge') === true) return null;
  if (write.readiness === undefined && write.nativeStatus === undefined) return null;
  const source = sourceLabel ?? text('plugins.triage.surface.merge.sourceFallback', 'the source');
  const { items, groups, runs } = alternativeEntries(write, text, source);
  // How the merge will be written, chosen beside the other ways to merge and shown again in its confirmation.
  const message = write.mergeMessageChoice?.() ?? write.alternatives?.find((alternative) =>
    alternative.disabledReason === null && alternative.mergeMessageChoice !== undefined)?.mergeMessageChoice?.() ?? null;
  if (message !== null) {
    items.push({ id: TRIAGE_MERGE_MESSAGE_ITEM_ID_V1, kind: 'checkbox', checked: message.value, label: message.label,
      ...(message.disabled ? { disabled: true } : {}) });
    runs.set(TRIAGE_MERGE_MESSAGE_ITEM_ID_V1, () => message.onChange(!message.value));
  }
  const view = presentTriageMergeReadinessV1(write, text, count, source);
  const readinessItems: MenuItem[] = view === null ? [] : [
    { id: 'triage-merge-readiness:head', label: view.head, disabled: true, ...(view.sub === null ? {} : { subtitle: view.sub }) },
    ...view.rows.map((row) => ({ id: `triage-merge-readiness:${row.id}`, label: row.title, ...(row.detail === undefined ? {} : { subtitle: row.detail }), disabled: true })),
  ];
  const bypassOffered = write.alternatives?.some((alternative) => alternative.id === 'withoutWaiting') === true;
  const refused = (write.unmetRequirements?.length ?? 0) > 0;
  // Never a disabled bypass control: when the source does not offer it, one quiet line under the choices says so.
  const refusalExplanation = refused && !bypassOffered ? (
    <Text
      variant="meta"
      tone="secondary"
      value={text(
        'plugins.triage.surface.merge.withoutWaiting.unavailable',
        'Merging without waiting for requirements isn’t available to you on this pull request.',
      )}
    />
  ) : null;
  // Cards have their readiness popover; the entry header keeps readiness and its Details in the one More menu.
  const explanation = placement === 'host' && view?.checksFailure != null ? (
    <Stack gap="small">
      {refusalExplanation}
      <TriageSourceReadFailureDetails failures={[view.checksFailure]} />
    </Stack>
  ) : refusalExplanation;
  if (items.length === 0 && groups.length === 0 && explanation === null && readinessItems.length === 0) return null;
  const label = text('plugins.triage.surface.merge.options', 'Merge options');
  return {
    label,
    items,
    readinessItems,
    groups,
    run: (id) => {
      const run = runs.get(id);
      if (run === undefined) return false;
      run();
      return true;
    },
    sheetTitle: refused
      ? text('plugins.triage.surface.merge.options.refused', 'Merge is refused until requirements are met')
      : label,
    explanation,
  };
}

function MergeChoices({ choices }: Readonly<{ choices: TriageMergeChoicesV1 }>): React.ReactElement | null {
  const [open, setOpen] = React.useState(false);
  // Beside its own readiness line, a card's ⋯ holds only the alternatives.
  if (choices.items.length === 0 && choices.groups.length === 0 && choices.explanation === null) return null;
  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      trigger={choices.label}
      triggerIcon="more"
      triggerAccessibilityLabel={choices.label}
      items={[...choices.items]}
      {...(choices.groups.length === 0 ? {} : { groups: [...choices.groups], showGroupLabels: true })}
      sheet={{
        title: choices.sheetTitle,
        ...(choices.explanation === null ? {} : { footer: choices.explanation }),
      }}
      onSelect={(id) => {
        if (id !== TRIAGE_MERGE_MESSAGE_ITEM_ID_V1) setOpen(false);
        choices.run(id);
      }}
    />
  );
}

/** The write itself: a method is always the reader's explicit choice, never a default picked for them. */
function TriageSourceWriteButton({
  write, methodId, title = write.title, variant = 'secondary', disabled = false,
}: Readonly<{ write: TriageDetailPrimaryWriteV1; methodId?: string; title?: string; variant?: 'primary' | 'secondary' | 'plain'; disabled?: boolean }>): React.ReactElement {
  const blocked = disabled || write.pending || write.reading === true || write.disabledReason !== null;
  if (write.actionRef !== undefined) return write.controllerFor === undefined
    ? <Button title={title} variant={variant} size="small" disabled onPress={() => {}} />
    : <Action.Control action={write.actionRef} title={title} variant={variant} disabled={blocked}
      signal={write.signal} controller={write.controllerFor(methodId)}
      fallback={<Button title={title} variant={variant} size="small" disabled onPress={() => {}} />} />;
  return <Button title={title} variant={variant} size="small" disabled={blocked} busy={write.pending}
    onPress={() => write.execute(methodId)} />;
}

function PrimaryWrite({
  write,
  quiet,
  held = false,
}: Readonly<{
  write: TriageDetailPrimaryWriteV1;
  quiet: boolean;
  held?: boolean;
}>): React.ReactElement {
  const [open, setOpen] = React.useState(false);
  const methods = write.methods;
  const blocked =
    held ||
    write.pending ||
    write.reading === true ||
    write.disabledReason !== null ||
    (methods !== undefined && methods.length === 0);
  // The chosen method is prepared within this menu's lifetime, so the menu stays while that press is pending.
  if (methods !== undefined && methods.length > 1 && (!blocked || write.pending)) {
    return (
      <Menu
        disabled={blocked}
        open={open}
        onOpenChange={setOpen}
        trigger={write.title}
        triggerAppearance={quiet || blocked ? 'control' : 'primary'}
        triggerAccessibilityLabel={write.title}
        items={methods.map((method) => createTriageSourceWriteMenuItem(write, {
          id: method.id,
          label: method.title,
        }, method.id))}
        onSelect={(id) => {
          setOpen(false);
          void write.execute(id);
        }}
      />
    );
  }
  const only = methods?.length === 1 ? methods[0] : undefined;
  return (
    <TriageSourceWriteButton write={write} methodId={only?.id}
      // One method is still an explicit choice: the menu row it would have been is the button's name.
      title={only === undefined || blocked ? write.title : only.title}
      variant={quiet || blocked ? 'secondary' : 'primary'}
      disabled={blocked}
    />
  );
}

/** A native state that replaces Merge while GitHub holds it: queued, or set to merge on its own. */
function NativeStateLine({
  icon,
  words,
  detail,
  action,
  failure,
}: Readonly<{
  icon: IconName;
  words: string;
  detail: string | null;
  action: TriageDetailPrimaryWriteV1;
  failure: TriageMergeReadinessV1['checksFailure'];
}>): React.ReactElement {
  const line = (
    <Row gap="small" align="center">
      <Icon name={icon} size="small" tone="secondary" />
      <Text variant="meta" value={words} numberOfLines={1} />
      {detail === null ? null : (
        <Text
          variant="meta"
          tone="secondary"
          value={detail}
          numberOfLines={1}
        />
      )}
      <TriageSourceWriteButton write={action} variant="plain" />
    </Row>
  );
  return failure === null ? line : (
    <Stack gap="small">
      {line}
      <TriageSourceReadFailureDetails failures={[failure]} />
    </Stack>
  );
}

export function TriageSourceWriteCluster(
  props: Readonly<{
    write: TriageDetailPrimaryWriteV1;
    /** The source's name as the reader knows it ("GitHub"); the readiness copy says whose answer it reports. */
    sourceLabel?: string | undefined;
    /**
     * Where Merge's alternatives live: behind the cluster's own ⋯ (default), or in the enclosing action row's one ⋯,
     * which reads them from `useTriageMergeChoicesV1`.
     */
    choices?: 'own' | 'host';
    /** A required check is red, and fixing it leads: Merge keeps its place and can't be pressed. */
    held?: boolean;
  }>,
): React.ReactElement {
  const { write } = props;
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  const source = props.sourceLabel ?? text('plugins.triage.surface.merge.sourceFallback', 'the source');
  const choices = useTriageMergeChoicesV1(write, props.sourceLabel, props.choices ?? 'own');
  const view = React.useMemo(
    () => presentTriageMergeReadinessV1(write, text, count, source),
    [write, text, count, source],
  );
  if (view === null) return <PrimaryWrite write={write} quiet />;
  const cancelAutoMerge = write.alternatives?.find(
    (alternative) => alternative.id === 'cancelAutoMerge',
  );
  if (cancelAutoMerge !== undefined) {
    const method = view.autoMerge?.method ?? null;
    return (
      <NativeStateLine
        icon="waiting"
        words={text(
          'plugins.triage.surface.merge.autoMerge.on',
          'Merges when the requirements are met',
        )}
        detail={
          method === null
            ? null
            : method === 'squash'
              ? text('plugins.triage.surface.merge.autoMerge.method.squash', 'Squash')
              : method === 'rebase'
                ? text('plugins.triage.surface.merge.autoMerge.method.rebase', 'Rebase')
                : text('plugins.triage.surface.merge.autoMerge.method.merge', 'Merge commit')
        }
        action={cancelAutoMerge}
        failure={view.checksFailure}
      />
    );
  }
  if (write.id === 'dequeue') {
    const position = view.queue?.position ?? null;
    const eta = view.queue?.etaSeconds ?? null;
    return (
      <NativeStateLine
        icon="list"
        words={
          position === null
            ? text('plugins.triage.surface.merge.queue.in', 'In the merge queue')
            : text('plugins.triage.surface.merge.queue.position', '#{position} in the merge queue', {
                position: String(position),
              })
        }
        detail={
          eta === null
            ? null
            : count('surface.merge.queue.eta', Math.max(1, Math.round(eta / 60)), {
                one: 'about 1 min',
                other: 'about {count} min',
              })
        }
        action={write}
        failure={view.checksFailure}
      />
    );
  }
  return (
    <Row gap="small" align="center" wrap>
      {/* In the action row (`host`), the readiness leads the row's ⋯ instead, so the header stays one row. */}
      {props.choices === 'host' ? null : <ReadinessLine view={view} source={source} />}
      <Row gap="xsmall" align="center">
        <PrimaryWrite write={write} quiet held={props.held === true} />
        {choices === null || props.choices === 'host' ? null : <MergeChoices choices={choices} />}
      </Row>
    </Row>
  );
}

const ROW_STYLE = Object.freeze({ minHeight: 34 });
const ROW_TEXT_STYLE = Object.freeze({ flex: 1, minWidth: 0 });
const POPOVER_STYLE = Object.freeze({ minWidth: 304, maxWidth: 420 });
