import * as React from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/plugin-sdk/errors';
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
  useExecutePluginAction,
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

import { useTriagePageRefresh } from './activityAgent.js';
import { useTriageEvidenceDisclosure, type TriageDetailPrimaryWriteV1 } from './evidenceDisclosure.js';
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

function sourceWriteSettlesQuietly(code: string): boolean {
  return (
    code === 'stale_surface' ||
    code === 'cancelled' ||
    code === 'canceled' ||
    code.endsWith('_declined') ||
    isActionApprovalDeclinedErrorCode(code) ||
    code === 'plugin_action_current_intent_rejected'
  );
}

/** A refusal before admission or a cancelled press could have no effect. */
export function triageSourceWriteRanNothing(code: string): boolean {
  return code === 'action_not_admitted' || sourceWriteSettlesQuietly(code);
}

function projectTransportFailure({ code, message, requestId, effectAttempted }: {
  code: string;
  message: string;
  requestId: string | undefined;
  effectAttempted: boolean | undefined;
}): TriageSourceWriteSettlementV1 | null {
  const transportFailure = { code, ...(requestId === undefined ? {} : { requestId }) };
  if (isActionOutcomeUnknownErrorCodeV1(code) || effectAttempted === true) return { kind: 'uncertain', transportFailure };
  if (sourceWriteSettlesQuietly(code)) return null;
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

/** What a write that wasn't applied says about itself, in the person's words. */
export function describeUnsettledTriageSourceWriteV1(
  settlement: Exclude<TriageSourceWriteSettlementV1, Readonly<{ kind: 'applied' }>>,
  source: string,
  text: ReturnType<typeof usePluginTranslation>,
): Readonly<{ title: string; description?: string }> {
  switch (settlement.kind) {
    case 'approval': return { title: text('plugins.triage.sourceWrite.approval', 'Waiting for approval') };
    case 'refused': return { title: text('plugins.triage.sourceWrite.refused', '{source} did not accept this change.', { source }) };
    case 'uncertain': return {
      title: text('plugins.triage.sourceWrite.uncertain', '{source} may already have made this change.', { source }),
      description: text('plugins.triage.sourceWrite.uncertain.description', 'Check it there before trying again.'),
    };
    case 'failed': {
      const fallback = text('plugins.triage.sourceWrite.failed', '{source} could not make this change.', { source });
      return {
        title: settlement.failure === undefined ? fallback : describeTriageSourceFailureV1(settlement.failure, fallback, text),
        ...(settlement.message === undefined ? {} : { description: settlement.message }),
      };
    }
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

function TriageSourceWriteRefresh({ refresh }: Readonly<{ refresh: () => Promise<void> }>): null {
  useTriagePageRefresh(refresh);
  return null;
}

/** One group of writes on one entry, with a shared hold after an uncertain result. */
export function TriageSourceWrites({
  writes,
  sourceName,
  sourceUrl,
  readResult: defaultReadResult,
  onSettled,
  children,
  renderControls = true,
  headerWrite,
  refreshFirstPage,
  renderWithRefresh,
}: Readonly<{
  writes: readonly TriageSourceWriteV1[];
  /** The provider's name, as the outcome line names it ("Sentry"). */
  sourceName: string;
  /** Where to check an uncertain outcome. */
  sourceUrl?: string;
  /** Shared result contract for property edits and button writes in this group. */
  readResult?: TriageSourceWriteResultReaderV1;
  onSettled?: (id: string, settlement: TriageSourceWriteSettlementV1) => void;
  /** Property controls share this group's settlement, notice and uncertain hold.
   * `settle` reconciles the aggregate once; children only refresh source-native facts.
   */
  children?: (group: Readonly<{
    held: boolean;
    controls: React.ReactElement | null;
    settle: (id: string, execution: SourceWriteExecution) => TriageSourceWriteSettlementV1 | null;
  }>) => React.ReactNode;
  renderControls?: boolean;
  /** Opts into the page refresh and resolves true when the source accepts a new first page. */
  refreshFirstPage?: () => Promise<boolean>;
  renderWithRefresh?: (content: React.ReactElement, refresh: () => Promise<void>) => React.ReactElement;
  /**
   * The id of the one write the entry header draws beside its actions (lab p7Issues/issue: Resolve beside
   * Investigate). The group then offers it to the mounted detail header with its outcome line, and draws nothing in
   * place; the source's own actions panel keeps a group without it.
   */
  headerWrite?: string;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const completePostMutation = useTriagePostMutationCompletion();
  const [last, setLast] = React.useState<Settled | null>(null);
  const [held, setHeld] = React.useState(false);
  const heldRef = React.useRef(false);
  const latest = React.useRef({ writes, defaultReadResult, onSettled, completePostMutation });
  React.useLayoutEffect(() => {
    latest.current = { writes, defaultReadResult, onSettled, completePostMutation };
  });

  const settle = React.useCallback((id: string, execution: SourceWriteExecution) => {
    const settlement = projectTriageSourceWriteSettlementV1(
      execution,
      latest.current.writes.find((write) => write.id === id)?.readResult ?? latest.current.defaultReadResult,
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

  const refresh = refreshFirstPage === undefined ? undefined : async () => {
    const wasHeld = heldRef.current;
    if (await refreshFirstPage() && wasHeld) {
      heldRef.current = false;
      setHeld(false);
    }
  };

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

  const settlement = last?.settlement;
  const transportFailure = settlement && 'transportFailure' in settlement ? settlement.transportFailure : undefined;
  const lastWrite =
    last === null ? undefined : writes.find((write) => write.id === last.id);
  // One element per outcome, so the header offer that carries it changes only when the outcome does.
  const notice = React.useMemo((): React.ReactNode => {
    const values = { source: sourceName };
    let notice: React.ReactNode = null;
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
          {...describeUnsettledTriageSourceWriteV1(settlement, sourceName, text)}
        />
      );
    } else if (settlement?.kind === 'refused') {
      notice = (
        <Banner
          tone="warning"
          {...describeUnsettledTriageSourceWriteV1(settlement, sourceName, text)}
        />
      );
    } else if (settlement?.kind === 'failed') {
      notice = (
        <Banner
          tone="danger"
          {...describeUnsettledTriageSourceWriteV1(settlement, sourceName, text)}
        />
      );
    } else if (settlement?.kind === 'uncertain') {
      notice = (
        <Banner
          tone="warning"
          {...describeUnsettledTriageSourceWriteV1(settlement, sourceName, text)}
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
    return notice;
  }, [host, lastWrite, settlement, sourceName, sourceUrl, text]);

  const offer = useTriageEvidenceDisclosure().primaryWrite?.offer;
  const offered = headerWrite === undefined ? undefined : writes.find((write) => write.id === headerWrite);
  const feedback = React.useMemo(() => notice === null && transportFailure === undefined ? undefined : (
    <>
      {notice}
      {transportFailure === undefined ? null : <TriageSourceReadFailureDetails failures={[transportFailure]} />}
    </>
  ), [notice, transportFailure]);
  const heldReason = held ? text('plugins.triage.sourceWrite.uncertain.description', 'Check it there before trying again.') : null;
  const headerOffer = React.useMemo((): TriageDetailPrimaryWriteV1 | null => {
    // The header is another plugin's mount, so only a fully named Action can travel there.
    if (offered === undefined || typeof offered.action === 'string') return null;
    const controller = controllers.get(offered.id);
    return {
      id: offered.id,
      title: offered.titleKey === undefined ? offered.title : text(offered.titleKey, offered.title),
      disabledReason: heldReason,
      pending: false,
      actionRef: offered.action,
      ...(controller === undefined ? {} : { controllerFor: () => controller }),
      ...(feedback === undefined ? {} : { feedback }),
      execute: async () => {},
    };
  }, [controllers, feedback, heldReason, offered, text]);
  React.useLayoutEffect(() => {
    if (offer === undefined || headerWrite === undefined) return undefined;
    offer(headerOffer);
    return () => { offer(null); };
  }, [headerOffer, headerWrite, offer]);
  if (headerWrite !== undefined && offer !== undefined) return <>{children?.({ held, settle, controls: null })}</>;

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

  const entry = children?.({ held, settle, controls });
  if (!entry && !(renderControls && controls) && feedback === undefined) return null;
  const content = (
    <Stack gap="small">
      {refresh === undefined ? null : <TriageSourceWriteRefresh refresh={refresh} />}
      {entry}
      {renderControls ? controls : null}
      {feedback}
    </Stack>
  );
  return refresh === undefined || renderWithRefresh === undefined ? content : renderWithRefresh(content, refresh);
}

/**
 * Comments on a source entry: the host's one item composer, with Internal | the source in its footer. The source
 * side posts through the source's comment Action (this group's settlement, notices and uncertain hold); Internal
 * posts to the entry's private Happier thread. A host without Discussions shows the plain fallback box instead.
 */
export function TriageSourceCommentComposer({
  action,
  buildInput,
  sourceName,
  sourceUrl,
  destination,
  readResult,
  unavailableReason,
  onPublished,
  refreshFirstPage,
  renderWithRefresh,
  internal,
}: Readonly<{
  action: PluginUiActionReference;
  /** The source's exact comment input for this body, or `null` when it cannot be formed. */
  buildInput: (body: string) => JsonValue | null;
  sourceName: string;
  sourceUrl?: string;
  /** How the source names this entry ("acme/web#127"), for the line saying where a comment lands. */
  destination?: string;
  /** The source's own comment-result vocabulary, when it is not the shared task-write result. */
  readResult?: TriageSourceWriteResultReaderV1;
  /** Why this viewer cannot comment on the source, as the source states it; posting there is disabled. */
  unavailableReason?: string | null;
  /** The confirmed comment, with the Action's own result, so the source can show it before the next read. */
  onPublished?: (result: unknown) => void;
  refreshFirstPage?: () => Promise<boolean>;
  /** Places the composer and lets a local retry use the same first-page refresh as the page. */
  renderWithRefresh?: (composer: React.ReactElement, refresh: () => Promise<void>) => React.ReactElement;
  /** The entry these comments are about; its private Internal thread sits beside the source. */
  internal: Readonly<{ anchor: TriageEntryRefV1 }>;
}>): React.ReactElement {
  const text = usePluginTranslation();
  // Only the fallback box (a host without Discussions) keeps its text here; the host composer owns its own draft.
  const [draft, setDraft] = React.useState('');
  const { execution, execute } = useExecutePluginAction(action);
  const values = { source: sourceName };
  const sendLabel = text('plugins.triage.sourceWrite.comment.publish', 'Post to {source}', values);
  const body = draft.trim();
  const writes = React.useMemo(
    (): readonly TriageSourceWriteV1[] => [
      {
        id: 'comment',
        action,
        input: body === '' ? null : buildInput(draft),
        title: sendLabel,
        variant: 'primary',
        icon: 'send',
        appliedTitle: 'Comment published',
        appliedTitleKey: 'plugins.triage.sourceWrite.comment.published',
        ...(readResult === undefined ? {} : { readResult }),
      },
    ],
    [action, body, buildInput, draft, readResult, sendLabel],
  );
  const onSettled = React.useCallback(
    (_id: string, settlement: TriageSourceWriteSettlementV1) => {
      if (settlement.kind !== 'applied') return;
      setDraft('');
      onPublished?.(settlement.result);
    },
    [onPublished],
  );
  const placeholder = text('plugins.triage.sourceWrite.comment.placeholder', 'Reply on {source}…', values);
  const reason = unavailableReason ?? undefined;
  return (
    <TriageSourceWrites writes={writes} sourceName={sourceName} {...(sourceUrl === undefined ? {} : { sourceUrl })}
      onSettled={onSettled} renderControls={false} {...(refreshFirstPage === undefined ? {} : { refreshFirstPage })}
      {...(renderWithRefresh === undefined ? {} : { renderWithRefresh })}>
      {({ held, settle, controls }) => {
        const fallback = (
          <Card padding="small" testID="triage-source-comment-card">
            <Stack gap="small">
              {reason === undefined ? null : <Text variant="micro" tone="neutral" value={reason} />}
              {reason !== undefined ? null : (
                <>
                  <TextField presentation="document" multiline minLines={1}
                    label={text('plugins.triage.sourceWrite.comment.label', 'Comment')}
                    value={draft} onChange={setDraft} placeholder={placeholder} />
                  <Row justify="flex-end">{controls}</Row>
                </>
              )}
            </Stack>
          </Card>
        );
        const onSend = async (comment: string) => {
          if (held || reason !== undefined || comment.trim() === '') return false;
          const input = buildInput(comment);
          if (input === null) return false;
          return settle('comment', await execute(input))?.kind === 'applied';
        };
        return (
          <AnchoredDiscussionThread anchor={internal.anchor} audience="internal" sourceName={sourceName}
            testID="triage-source-comment-internal-thread"
            externalComment={{
              placeholder, sendLabel, disabled: held || reason !== undefined, pending: execution.status === 'pending', onSend, fallback,
              ...(destination === undefined ? {} : { destination }),
              ...(reason === undefined ? {} : { unavailableReason: reason }),
            }}
            fallback={fallback} />
        );
      }}
    </TriageSourceWrites>
  );
}
