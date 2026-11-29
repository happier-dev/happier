import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/plugin-sdk/errors';
import type {
  PluginUiActionControlController,
  PluginUiActionControlExecution,
  PluginUiActionReference,
} from '@happier-dev/plugin-sdk/ui';
import {
  Action,
  AnchoredDiscussionThread,
  Banner,
  Button,
  Card,
  Row,
  Stack,
  Text,
  TextField,
  Toggle,
  usePluginHostApi,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import type { PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import {
  TriageTaskWriteResultV1Schema,
  describeTriageSourceFailureV1,
  type TriageEntryRefV1,
  type TriageSourceFailureV1,
} from '@happier-dev/triage-protocol/v1';

import { useTriagePostMutationCompletion } from './postMutation.js';
import { TriageSourceReadFailureDetails } from './readFailure.js';

/**
 * A person's native source writes in a source detail panel (Sentry resolve, a Linear comment, …).
 *
 * Every write is the source's own declared Action. Buttons use the host-rendered `Action.Control`;
 * property controls use the public Action hook and return its execution to this same group.
 * The host runs each Action as the present user under its declared confirmation and approval
 * policy. This file prepares button inputs and projects every settlement once. It never replays:
 * an outcome that may already have reached the provider withholds every write in the group until
 * the entry is read again.
 */

type SourceWriteExecution = PluginUiActionControlExecution | PluginActionExecution;
type SourceWriteTransportFailure = Readonly<{ code: string; requestId?: string }>;

/** What a settled write means to the person who pressed it. */
export type TriageSourceWriteSettlementV1 =
  /** `result` is the Action's own result, for a source that shows what it confirmed (the posted comment). */
  | Readonly<{ kind: 'applied'; result?: unknown }>
  | Readonly<{ kind: 'refused' }>
  | Readonly<{ kind: 'uncertain'; transportFailure?: SourceWriteTransportFailure }>
  | Readonly<{
      kind: 'failed';
      failure?: TriageSourceFailureV1;
      message?: string;
      transportFailure?: SourceWriteTransportFailure;
    }>
  | Readonly<{ kind: 'approval' }>;

/** A declined confirmation, a cancelled preparation or a retired mount ran nothing. */
function ranNothing(code: string): boolean {
  return (
    code === 'stale_surface' ||
    code === 'cancelled' ||
    code === 'canceled' ||
    code.endsWith('_declined') ||
    code === 'plugin_action_current_intent_rejected' ||
    code === 'action_not_admitted'
  );
}

function projectTransportFailure({ code, message, requestId, effectAttempted }: {
  code: string;
  message: string;
  requestId: string | undefined;
  effectAttempted: boolean | undefined;
}): TriageSourceWriteSettlementV1 | null {
  const transportFailure = { code, ...(requestId === undefined ? {} : { requestId }) };
  if (isActionOutcomeUnknownErrorCodeV1(code) || effectAttempted === true) return { kind: 'uncertain', transportFailure };
  if (ranNothing(code)) return null;
  return { kind: 'failed', message, transportFailure };
}

/**
 * Projects the Action settlement from a host control or a property hook. `null` means there is
 * nothing to present. Anything that may have dispatched without a readable answer is uncertain.
 */
export function projectTriageSourceWriteSettlementV1(
  execution: SourceWriteExecution,
  readResult?: TriageSourceWriteResultReaderV1,
): TriageSourceWriteSettlementV1 | null {
  if ('status' in execution) {
    if (execution.status === 'idle' || execution.status === 'pending') return null;
    if (execution.status === 'error' || execution.status === 'outcomeUnknown') {
      return projectTransportFailure({
        code: execution.code, message: execution.message, requestId: execution.requestId,
        effectAttempted: execution.status === 'outcomeUnknown' || execution.effectAttempted,
      });
    }
  } else if (!execution.ok) {
    return projectTransportFailure({
      code: execution.errorCode, message: execution.error, requestId: execution.requestId,
      effectAttempted: execution.effectAttempted,
    });
  }
  if (isPluginActionApprovalRequestCreated(execution.result)) return { kind: 'approval' };
  if (readResult !== undefined) return readResult(execution.result);
  const result = TriageTaskWriteResultV1Schema.safeParse(execution.result);
  if (!result.success) return { kind: 'uncertain' };
  switch (result.data.kind) {
    case 'applied':
      return { kind: 'applied' };
    case 'refused':
      return { kind: 'refused' };
    case 'uncertain':
      return { kind: 'uncertain' };
    case 'failed':
      return { kind: 'failed', failure: result.data.failure };
  }
}

/** Applied and unreadable outcomes may have changed the provider, so the aggregate reads the entry again. */
function mayHaveChangedProvider(
  settlement: TriageSourceWriteSettlementV1,
): boolean {
  return settlement.kind === 'applied' || settlement.kind === 'uncertain';
}

/**
 * A source whose write Action publishes its own result vocabulary (not the shared task-write result) reads it here.
 * An unreadable result is `uncertain`: it may already have reached the provider.
 */
export type TriageSourceWriteResultReaderV1 = (result: unknown) => TriageSourceWriteSettlementV1;

export type TriageSourceWriteV1 = Readonly<{
  /** Stable within the group; it keys the host control. */
  id: string;
  action: PluginUiActionReference;
  /** The exact Action input for this press, or `null` while the write cannot be formed. */
  input: JsonValue | null;
  title: string;
  titleKey?: string;
  variant?: 'primary' | 'secondary' | 'plain' | 'destructive';
  /** The control's leading glyph (a comment's Publish carries `send`). */
  icon?: 'send';
  /** The sentence for a confirmed result, when the changed entry does not already say it. */
  appliedTitle?: string;
  appliedTitleKey?: string;
  /** The source's own result vocabulary; omitted, the shared task-write result. */
  readResult?: TriageSourceWriteResultReaderV1;
}>;

type Settled = Readonly<{
  id: string;
  settlement: TriageSourceWriteSettlementV1;
}>;

/**
 * One group of writes on one entry: their host controls and the one line their last outcome
 * earns. Remount the group (key it by the entry's observation) to lift an uncertain hold.
 */
export function TriageSourceWrites({
  writes,
  sourceName,
  sourceUrl,
  onSettled,
  children,
  placeControls,
}: Readonly<{
  writes: readonly TriageSourceWriteV1[];
  /** The provider's name, as the outcome line names it ("Sentry"). */
  sourceName: string;
  /** Where to check an uncertain outcome. */
  sourceUrl?: string;
  onSettled?: (id: string, settlement: TriageSourceWriteSettlementV1) => void;
  /** Property controls share this group's settlement, notice and uncertain hold.
   * `settle` reconciles the aggregate once; children only refresh source-native facts.
   */
  children?: (group: Readonly<{
    held: boolean;
    settle: (id: string, execution: SourceWriteExecution) => TriageSourceWriteSettlementV1 | null;
  }>) => React.ReactNode;
  /**
   * Seats the group's host controls inside the caller's own frame (a comment card's toolbar). The group's outcome
   * line still follows the frame, so a settlement never reshapes the card.
   */
  placeControls?: (controls: React.ReactElement) => React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const completePostMutation = useTriagePostMutationCompletion();
  const [last, setLast] = React.useState<Settled | null>(null);
  const [held, setHeld] = React.useState(false);
  const heldRef = React.useRef(false);
  const latest = React.useRef({ writes, onSettled, completePostMutation });
  React.useLayoutEffect(() => {
    latest.current = { writes, onSettled, completePostMutation };
  });

  const settle = React.useCallback((id: string, execution: SourceWriteExecution) => {
    const settlement = projectTriageSourceWriteSettlementV1(
      execution,
      latest.current.writes.find((write) => write.id === id)?.readResult,
    );
    if (settlement === null) return null;
    if (settlement.kind === 'uncertain') {
      heldRef.current = true;
      setHeld(true);
    }
    setLast({ id, settlement });
    latest.current.onSettled?.(id, settlement);
    if (mayHaveChangedProvider(settlement))
      void latest.current.completePostMutation().catch(() => undefined);
    return settlement;
  }, []);

  const controllers = React.useMemo(() => {
    const byId = new Map<string, PluginUiActionControlController>();
    for (const { id } of writes) {
      byId.set(id, {
        prepare: () => {
          const input =
            latest.current.writes.find((write) => write.id === id)?.input ??
            null;
          return heldRef.current || input === null ? null : { input };
        },
        onSettled: (execution) => {
          settle(id, execution);
        },
      });
    }
    return byId;
    // A controller is per write id; its input is read at preparation, never captured.
  }, [writes.map((write) => write.id).join('\u001f'), settle]);

  const values = { source: sourceName };
  let notice: React.ReactNode = null;
  const settlement = last?.settlement;
  const transportFailure = settlement && 'transportFailure' in settlement ? settlement.transportFailure : undefined;
  const lastWrite =
    last === null ? undefined : writes.find((write) => write.id === last.id);
  if (settlement?.kind === 'applied') {
    notice = (
      <Banner
        tone="info"
        title={
          lastWrite?.appliedTitle === undefined
            ? text(
                'plugins.triage.sourceWrite.applied',
                '{source} confirmed the change.',
                values,
              )
            : lastWrite.appliedTitleKey === undefined
              ? lastWrite.appliedTitle
              : text(lastWrite.appliedTitleKey, lastWrite.appliedTitle)
        }
      />
    );
  } else if (settlement?.kind === 'approval') {
    notice = (
      <Banner
        tone="neutral"
        title={text(
          'plugins.triage.sourceWrite.approval',
          'Waiting for approval',
        )}
      />
    );
  } else if (settlement?.kind === 'refused') {
    notice = (
      <Banner
        tone="warning"
        title={text(
          'plugins.triage.sourceWrite.refused',
          '{source} did not accept this change.',
          values,
        )}
      />
    );
  } else if (settlement?.kind === 'failed') {
    const fallback = text(
      'plugins.triage.sourceWrite.failed',
      '{source} could not make this change.',
      values,
    );
    notice = (
      <Banner
        tone="danger"
        title={
          settlement.failure === undefined
            ? fallback
            : describeTriageSourceFailureV1(settlement.failure, fallback, text)
        }
        {...(settlement.message === undefined
          ? {}
          : { description: settlement.message })}
      />
    );
  } else if (settlement?.kind === 'uncertain') {
    notice = (
      <Banner
        tone="warning"
        title={text(
          'plugins.triage.sourceWrite.uncertain',
          '{source} may already have made this change.',
          values,
        )}
        description={text(
          'plugins.triage.sourceWrite.uncertain.description',
          'Check it there before trying again.',
        )}
        {...(sourceUrl === undefined
          ? {}
          : {
              action: (
                <Button
                  variant="secondary"
                  size="small"
                  title={text(
                    'plugins.triage.sourceWrite.open',
                    'Open in {source}',
                    values,
                  )}
                  onPress={() => {
                    void host.openExternalLink(sourceUrl);
                  }}
                />
              ),
            })}
      />
    );
  }

  // The writes are operations beside the entry, side by side (lab c4 Resolve), never bars across the pane.
  const controls = writes.length === 0 ? null : (
    <Row gap="small" align="center" wrap>
      {writes.map((write) => (
        <Action.Control
          key={write.id}
          action={write.action}
          controller={controllers.get(write.id)!}
          title={write.title}
          {...(write.titleKey === undefined
            ? {}
            : { titleKey: write.titleKey })}
          {...(write.variant === undefined ? {} : { variant: write.variant })}
          {...(write.icon === undefined ? {} : { icon: write.icon })}
          disabled={held || write.input === null}
        />
      ))}
    </Row>
  );

  return (
    <>
      {children?.({ held, settle })}
      {controls === null || placeControls === undefined ? controls : placeControls(controls)}
      {notice}
      {transportFailure === undefined ? null : <TriageSourceReadFailureDetails failures={[transportFailure]} />}
    </>
  );
}

/**
 * A comment on the entry, published by the source's own comment Action through the host control: the one comment
 * box every source ends its Activity with (lab c7: one line that grows as the comment does). The field is the
 * author's; the Publish button is the host's, so a draft is never sent without a person's press. A published
 * comment clears the draft; any other outcome keeps it. *
 * With `internal`, an Internal switch (off by default) moves the box to the entry's private Happier thread: the
 * host's Discussion composer, never the source. Who can read it and that agents asked there reply only there are
 * the host's to say. The switch turns itself off after an Internal comment is sent, so the next one is public again.
 */
export function TriageSourceCommentComposer({
  action,
  buildInput,
  sourceName,
  sourceUrl,
  readResult,
  unavailableReason,
  onPublished,
  internal,
}: Readonly<{
  action: PluginUiActionReference;
  /** The source's exact comment input for this body, or `null` when it cannot be formed. */
  buildInput: (body: string) => JsonValue | null;
  sourceName: string;
  sourceUrl?: string;
  /** The source's own comment-result vocabulary, when it is not the shared task-write result. */
  readResult?: TriageSourceWriteResultReaderV1;
  /** Why this viewer cannot comment here, as the source states it; the box is replaced by that sentence. */
  unavailableReason?: string | null;
  /** The confirmed comment, with the Action's own result, so the source can show it before the next read. */
  onPublished?: (result: unknown) => void;
  /** The entry this box comments on, offering its private Internal thread beside the public comment. */
  internal?: Readonly<{ anchor: TriageEntryRefV1 }>;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const [draft, setDraft] = React.useState('');
  const [internalOn, setInternalOn] = React.useState(false);
  const turnInternalOff = React.useCallback(() => setInternalOn(false), []);
  const body = draft.trim();
  const writes = React.useMemo(
    (): readonly TriageSourceWriteV1[] => [
      {
        id: 'comment',
        action,
        input: body === '' ? null : buildInput(draft),
        title: 'Publish comment',
        titleKey: 'plugins.triage.sourceWrite.comment.publish',
        variant: 'primary',
        icon: 'send',
        appliedTitle: 'Comment published',
        appliedTitleKey: 'plugins.triage.sourceWrite.comment.published',
        ...(readResult === undefined ? {} : { readResult }),
      },
    ],
    [action, body, buildInput, draft, readResult],
  );
  const onSettled = React.useCallback(
    (_id: string, settlement: TriageSourceWriteSettlementV1) => {
      if (settlement.kind !== 'applied') return;
      setDraft('');
      onPublished?.(settlement.result);
    },
    [onPublished],
  );
  // The switch reads as its word: the switch itself, then "Internal", one group at the toolbar's start.
  const internalSwitch = internal === undefined ? null : (
    <Row gap="small" align="center">
      <Toggle
        testID="triage-source-comment-internal"
        label={text('plugins.triage.sourceWrite.comment.internal', 'Internal')}
        value={internalOn}
        onChange={setInternalOn}
      />
      <Text variant="meta" tone="secondary" valueKey="plugins.triage.sourceWrite.comment.internal" fallback="Internal" />
    </Row>
  );
  if (internal !== undefined && internalOn) {
    // Internal: the host's own Discussion composer, drawn as the same flat card; the switch stays at its start edge
    // under it, so turning Internal off is where turning it on was.
    return (
      <Stack gap="small">
        <AnchoredDiscussionThread anchor={internal.anchor} audience="internal" sourceName={sourceName}
          onPosted={turnInternalOff} testID="triage-source-comment-internal-thread" />
        {internalSwitch}
      </Stack>
    );
  }
  if (unavailableReason !== undefined && unavailableReason !== null) {
    return internalSwitch === null ? <Text variant="micro" tone="neutral" value={unavailableReason} /> : (
      <Stack gap="small">{internalSwitch}<Text variant="micro" tone="neutral" value={unavailableReason} /></Stack>
    );
  }
  // Public: one flat hairline card (work-loop R3 external-act): the comment written in place, then one toolbar with
  // the Internal switch at its start and the host's Publish at its end. The outcome line follows the card.
  return (
    <TriageSourceWrites
      writes={writes}
      sourceName={sourceName}
      {...(sourceUrl === undefined ? {} : { sourceUrl })}
      onSettled={onSettled}
      placeControls={(controls) => (
        <Card padding="small" testID="triage-source-comment-card">
          <Stack gap="small">
            <TextField
              presentation="document"
              multiline
              minLines={1}
              label={text('plugins.triage.sourceWrite.comment.label', 'Comment')}
              value={draft}
              onChange={setDraft}
              placeholder={text(
                'plugins.triage.sourceWrite.comment.placeholder',
                'Write a comment',
              )}
            />
            <Row gap="small" align="center" justify="space-between">
              {internalSwitch ?? <Row />}
              {controls}
            </Row>
          </Stack>
        </Card>
      )}
    />
  );
}
