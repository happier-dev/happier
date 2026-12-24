import * as React from 'react';
import type { DatabaseAccessSummaryV1, DatabaseRelationV1 } from '@happier-dev/plugin-sdk/database';
import {
  Action,
  Button,
  ContentInset,
  ErrorState,
  Icon,
  Item,
  List,
  ModalCardFooterActions,
  PageHeader,
  Row,
  Stack,
  Status,
  Surface,
  Text,
  usePluginTranslation,
  ValueChange,
  type PluginTranslate,
  type PluginUiFocusTarget,
} from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/components';
import { projectPluginActionRejectionV1, useHostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import { useDatabaseAccess, useStructure, useWorkbenchDraft, useWorkbenchInstance } from '../hooks.js';
import type { WorkbenchApplyOutcome, WorkbenchConflictReloadFailure, WorkbenchReview } from '../models.js';
import { databaseFailureDetails } from '../operationError.js';
import { projectRelationColumns } from '../projections.js';
import { presentCell } from './cells.js';
import { isIdentifierColumn } from './grid.js';
import { NewRow } from './NewRow.js';
import { translateUnverifiedServerNotice } from './connectionCopy.js';
import { formatMoment } from './insights/format.js';
import { renderWorkbenchWriteSetup } from './writeSetup.js';

/** A bar at the page's end stands clear of its edge. */
const PAGE_END = { paddingBottom: HAPPIER_PAGE_METRICS.cardPaddingPx } as const;
const REVIEW_COLUMN = {
  ...PAGE_END,
  alignSelf: 'center',
  width: '100%',
  maxWidth: HAPPIER_PAGE_METRICS.columnMaxWidthPx.reading,
} as const;

function countLine(
  counts: Readonly<{ edits: number; inserts: number; removals: number }>,
  translate: PluginTranslate,
): string {
  return [
    counts.edits
      ? translate('plugins.database.staged.edits', '{count} edited', {
          count: String(counts.edits),
        })
      : null,
    counts.inserts
      ? translate('plugins.database.staged.inserts', '{count} new', {
          count: String(counts.inserts),
        })
      : null,
    counts.removals
      ? translate('plugins.database.staged.removals', '{count} deleted', {
          count: String(counts.removals),
        })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function outcomeLine(
  outcome: WorkbenchApplyOutcome | undefined,
  translate: PluginTranslate,
): Readonly<{ text: string; tone: 'success' | 'danger' | 'attention' }> | null {
  if (!outcome || 'execution' in outcome) return null;
  switch (outcome.kind) {
    case 'applied':
      return {
        text: outcome.count === '1'
          ? translate('plugins.database.apply.appliedOne', '1 change applied')
          : translate(
            'plugins.database.apply.applied',
            '{count} changes applied',
            { count: outcome.count },
          ),
        tone: 'success',
      };
    case 'conflict':
      // Says what happened in words, never the producer's reason code, and how to go on (lab dbEdit/conflict).
      return {
        text: outcome.why === 'row_missing'
          ? translate('plugins.database.apply.conflictRemoved',
            'Nothing was applied: someone removed a row after you loaded it. Your changes are kept. Take that change back, or reload this row.')
          : outcome.why === 'relation_changed'
            ? translate('plugins.database.apply.conflictRelation',
              'Nothing was applied: the table changed after you loaded it. Your changes are kept. Take these changes back and reload the table before editing again.')
            : translate('plugins.database.apply.conflictChanged',
              'Nothing was applied: someone changed a row after you loaded it. Your changes are kept. Take that change back, or reload this row.'),
        tone: 'attention',
      };
    case 'refused':
      return {
        text:
          ('reason' in outcome.failure ? outcome.failure.reason : undefined) ??
          (outcome.constraint
            ? translate(
                'plugins.database.apply.constraint',
                'The database refused a change ({constraint}). Your changes are kept.',
                { constraint: outcome.constraint },
              )
            : translate(
                'plugins.database.apply.refused',
                'The database refused these changes. Your changes are kept.',
              )),
        tone: 'danger',
      };
    case 'unknown':
      return {
        text: translate(
          'plugins.database.apply.unknown',
          'The connection dropped before the result came back. Reload the table to see what was saved.',
        ),
        tone: 'attention',
      };
  }
}

/** The floating bar while changes are staged: what's waiting, and the one way forward. */
export function StagedBar(props: Readonly<{ onReview: () => void; receiptFocusTarget?: PluginUiFocusTarget }>) {
  const translate = usePluginTranslation();
  const draft = useWorkbenchDraft(useWorkbenchInstance());
  const total =
    draft.counts.edits + draft.counts.inserts + draft.counts.removals;
  const outcome = outcomeLine(draft.outcome, translate);
  if (total === 0) {
    // The bar becomes the receipt (lab dbEdit-applied): what was written, together, and when.
    return outcome?.tone === 'success' && draft.outcome?.kind === 'applied' ? (
      <Row justify="center" focusTarget={props.receiptFocusTarget} style={PAGE_END}>
      <Surface materialRole="floating" floatingRole="panel" padding="small">
        <Row gap="small" align="center">
          <Icon name="check" tone="success" />
          <Text value={outcome.text} />
          <Text
            tone="secondary"
            value={translate('plugins.database.apply.appliedWhen', 'in one transaction · {time}', {
              time: formatMoment(Date.parse(draft.outcome.at)),
            })}
          />
        </Row>
      </Surface>
      </Row>
    ) : null;
  }
  // A floating pill centred under the rows, at its content's width, as the receipt it becomes (lab dbEdit-staged).
  return (
    <Row justify="center" style={PAGE_END}>
    <Surface materialRole="floating" floatingRole="panel" padding="small">
      <Row gap="small" align="center">
        <Text value={countLine(draft.counts, translate)} />
        <Button
          variant="plain"
          size="small"
          title={translate('plugins.database.staged.discard', 'Discard')}
          onPress={draft.discard}
        />
        <Button
          variant="primary"
          size="small"
          title={translate('plugins.database.staged.review', 'Review')}
          onPress={props.onReview}
        />
      </Row>
    </Surface>
    </Row>
  );
}

function changesLabel(count: number, translate: PluginTranslate): string {
  return count === 1
    ? translate('plugins.database.review.oneChange', '1 change')
    : translate('plugins.database.review.changes', '{count} changes', { count: String(count) });
}

/** One staged row (lab dbEdit-review): each row by its key and name, each column old → new, a take-back on each. */
function ReviewRow(
  props: Readonly<{
    relation: DatabaseRelationV1;
    targetKey: string;
    /** A row that may be saved already is checked and taken back, never edited and sent again. */
    editable: boolean;
    row: WorkbenchReview[number]['rows'][number];
    translate: PluginTranslate;
    conflict?: Readonly<{ rowKey: string; notice: string; reloadFailure?: WorkbenchConflictReloadFailure }>;
    /** The database refused this row's change; the sentence stands at it (lab dbEdit/refused). */
    refusal?: Readonly<{ notice: string; details: string }>;
    onReload: (rowKey: string) => Promise<void>;
    onTakeBack: (rowKey: string) => void;
  }>,
) {
  const { row, translate } = props;
  const { relationStructure } = useStructure(props.relation);
  const identifiers = React.useMemo(() => new Set(
    relationStructure
      ? projectRelationColumns(relationStructure.columns, relationStructure)
          .filter((column) => isIdentifierColumn(column))
          .map((column) => column.name)
      : undefined,
  ), [relationStructure]);
  const conflict = props.conflict?.rowKey === row.rowKey ? props.conflict : undefined;
  const reloadFailure = conflict?.reloadFailure;
  const canReload = conflict !== undefined && row.kind !== 'insert';
  const stagedRow = React.useMemo(() => ({ rowKey: row.rowKey,
    values: row.changes.flatMap(change => change.new ? [{ column: change.column, value: change.new }] : []) }), [row]);
  const takeBack = (
    <Button
      variant="plain"
      size="small"
      title={translate('plugins.database.review.takeBack', 'Take back')}
      // Several rows each offer Take back: its name says which row it takes back.
      accessibilityLabel={translate('plugins.database.review.takeBackRow', 'Take back {row}', {
        row: row.kind === 'insert' ? translate('plugins.database.review.insert', 'New row') : row.label,
      })}
      onPress={() => props.onTakeBack(row.rowKey)}
    />
  );
  return (
    <Item
      testID="database-workbench-review-row"
      accessoryWraps={canReload}
      icon={
        <Icon
          name={row.kind === 'insert' ? 'add' : row.kind === 'delete' ? 'close' : 'edit'}
          tone={row.kind === 'insert' ? 'success' : row.kind === 'delete' ? 'danger' : 'info'}
        />
      }
      title={
        row.kind === 'insert'
          ? translate('plugins.database.review.insert', 'New row')
          : row.label
      }
      {...(row.kind === 'delete'
        ? { subtitle: translate('plugins.database.review.delete', 'Delete row') }
        : {})}
      accessory={canReload ? (
        <Row gap="small">
          {takeBack}
          <Button
            variant="secondary"
            size="small"
            title={translate('plugins.database.review.reloadRow', 'Reload')}
            onPress={() => props.onReload(row.rowKey)}
          />
        </Row>
      ) : row.kind === 'insert' && props.editable && relationStructure ? (
        <Row gap="small">
          {takeBack}
          <NewRow columns={relationStructure.columns} targetKey={props.targetKey} relation={props.relation} staged={stagedRow} />
        </Row>
      ) : takeBack}
    >
      {conflict || props.refusal || row.kind !== 'delete' ? (
        <Stack gap="small">
          {props.refusal ? <ErrorState layout="line" kind="error" title={props.refusal.notice} details={props.refusal.details} /> : null}
          {conflict ? (
            <ErrorState layout="line" title={canReload ? conflict.notice : translate(
              'plugins.database.review.conflictInsert',
              'Nothing was applied. The new row is still staged. Take it back to continue.',
            )} />
          ) : null}
          {reloadFailure?.kind === 'failed' ? (
            <Action.Failure execution={projectPluginActionRejectionV1(reloadFailure.error, translate)} />
          ) : reloadFailure ? (
            <Text tone="secondary" value={reloadFailure.kind === 'missing'
              ? translate('plugins.database.review.reloadMissing', 'This row is no longer there.')
              : translate('plugins.database.review.reloadIncomplete', 'The full row could not be read.')} />
          ) : null}
          {row.kind === 'delete' ? null : row.changes.map((change) => {
            const identifier = identifiers.has(change.column);
            const next =
              change.new?.kind === 'default'
                ? translate('plugins.database.cell.default', 'default')
                : presentCell(change.new?.kind === 'value' ? change.new.cell : undefined, translate, { identifier }).text;
            // Each column old → new inline (lab dbEdit-review); a new row's field has only its new value.
            return (
              <ValueChange
                key={change.column}
                testID="database-workbench-review-change"
                identifier
                label={change.column}
                {...(change.old === undefined ? {} : { before: presentCell(change.old, translate, { identifier }).text })}
                after={next}
              />
            );
          })}
        </Stack>
      ) : null}
    </Item>
  );
}

/**
 * The access decider's person refusals: they stand until the Environment's manager changes its database access. While
 * a refusal stands its recovery is the way forward and Apply, which would refuse again, steps back.
 */
const POLICY_REFUSALS: ReadonlySet<string> = new Set<NonNullable<DatabaseAccessSummaryV1['reason']>>([
  'database_editing_off', 'database_not_an_editor',
]);

/**
 * Review old → new before anything is written. Apply is the single committing control; on Production it says so.
 * Changes stay staged through a conflict or refusal, so nothing typed is lost.
 */
export function StagedReview(
  props: Readonly<{
    relation: DatabaseRelationV1;
    targetKey: string;
    onClose: (applied?: true) => void;
  }>,
) {
  const translate = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const draft = useWorkbenchDraft(instance, props);
  const { groups: review, input: reviewedInput } = React.useMemo(
    () => draft.review(),
    [draft],
  );
  const descriptor = instance.target(props.targetKey);
  const host = useHostDatabaseWorkbench();
  const target = descriptor.target.kind === 'deployment_service' || descriptor.target.kind === 'managed_deployment'
    ? descriptor.target : null;
  const production = descriptor.origin.environment === 'production';
  const apply = draft.apply(props.relation);
  const outcome = outcomeLine(draft.outcome, translate);
  const rowConflict = draft.outcome?.kind === 'conflict' && draft.outcome.why !== 'relation_changed' ? draft.outcome : undefined;
  const refusal = draft.outcome?.kind === 'refused' ? draft.outcome : undefined;
  // The refused row says it; without one named, the notice under the rows does.
  const refusedRow = refusal && 'failure' in refusal && refusal.rowKey !== undefined ? refusal : undefined;
  const refusalCode = refusal && ('failure' in refusal ? refusal.failure.code : refusal.execution.code);
  const execution = draft.outcome && 'execution' in draft.outcome ? draft.outcome.execution : undefined;
  // These changes may be saved already. Apply waits for a fresh table; a batch with a new row stays closed after it.
  const unknown = draft.outcome?.kind === 'unknown' ? draft.outcome : undefined;
  const reloadFailure = unknown?.reload?.kind === 'failed' ? unknown.reload : undefined;
  const awaitingReload = unknown !== undefined && unknown.reload?.kind !== 'done';
  const unsureInsert = unknown?.reload?.kind === 'done';
  const [reloading, setReloading] = React.useState(false);
  const reloadTable = async () => {
    setReloading(true);
    try { await instance.reloadAfterUnknownApply({ targetKey: props.targetKey, relation: props.relation }); }
    finally { setReloading(false); }
  };
  // A setup completion or a fresh selected access reply can resolve the refusal.
  const [recoveredFor, setRecoveredFor] = React.useState<typeof refusal>(undefined);
  const refusalRef = React.useRef(refusal);
  refusalRef.current = refusal;
  const onConfigured = React.useCallback(() => setRecoveredFor(refusalRef.current), []);
  const writeSetup = renderWorkbenchWriteSetup(host, target, refusalCode, onConfigured);
  const policyRefusal = refusalCode !== undefined && POLICY_REFUSALS.has(refusalCode);
  const policyLifted = policyRefusal && recoveredFor === refusal;
  const refusalStands = writeSetup != null ? recoveredFor !== refusal : policyRefusal && !policyLifted;
  const access = useDatabaseAccess(props.targetKey, false);
  const { refresh: refreshAccess, status: accessStatus, value: selectedAccess, canWrite } = access;
  const accessAtRefusal = React.useRef<{ refusal: typeof refusal; value: typeof selectedAccess } | undefined>(undefined);
  React.useEffect(() => {
    if (!policyRefusal) return;
    accessAtRefusal.current = { refusal, value: instance.access(props.targetKey).get().data };
    refreshAccess();
  }, [instance, policyRefusal, props.targetKey, refusal, refreshAccess]);
  React.useEffect(() => {
    const previous = accessAtRefusal.current;
    if (policyRefusal && previous && previous.refusal === refusal && accessStatus === 'ready'
      && canWrite && selectedAccess !== undefined && selectedAccess !== previous.value) {
      setRecoveredFor(refusal);
    }
  }, [accessStatus, canWrite, policyRefusal, refusal, selectedAccess]);
  const policy = access.value?.setBy === 'environment' ? access.value : null;
  const engineIsMysql = descriptor.engine === 'mysql';
  const total = draft.counts.edits + draft.counts.inserts + draft.counts.removals;
  // A new Apply result belongs to this Review. The relation can still hold an older result.
  const openedWith = React.useRef(draft.outcome);
  const rowKeyToFocus = (rowConflict ?? refusedRow)?.rowKey;
  const { targetKey, relation: reviewRelation, onClose } = props;
  const focusRequest = React.useMemo(() =>
    draft.outcome !== openedWith.current && rowKeyToFocus !== undefined
      ? { key: instance.draftKey({ targetKey, relation: reviewRelation, rowKey: rowKeyToFocus }) }
      : undefined, [draft.outcome, instance, reviewRelation, rowKeyToFocus, targetKey]);
  React.useEffect(() => {
    if (draft.outcome !== openedWith.current && draft.outcome?.kind === 'applied') onClose(true);
    else if (total === 0) onClose();
  }, [draft.outcome, onClose, total]);
  // The reloaded table is what the person has to check, so Review steps back to it with the changes still staged.
  const wasAwaitingReload = React.useRef(awaitingReload);
  React.useEffect(() => {
    if (wasAwaitingReload.current && !awaitingReload) onClose();
    wasAwaitingReload.current = awaitingReload;
  }, [awaitingReload, onClose]);
  if (total === 0) return null;

  const count = String(total);
  const environmentName = target?.kind === 'managed_deployment' ? descriptor.origin.environmentName
    : target?.kind === 'deployment_service' ? descriptor.origin.label : undefined;
  return (
    <Stack gap="large" grow style={REVIEW_COLUMN}>
      {/* The Review stands in the page's column, so its title is a page title on the content edge; Cancel ends it. */}
      <PageHeader
        // On Production the title is the confirmation itself (lab dbEdit/production): the verb, the count and where.
        title={
          production
            ? total === 1
              ? translate('plugins.database.review.titleProductionOne', 'Apply 1 change to Production')
              : translate('plugins.database.review.titleProductionCount', 'Apply {count} changes to Production', { count })
            : total === 1
              ? translate('plugins.database.review.titleOne', 'Review 1 change')
              : translate('plugins.database.review.titleCount', 'Review {count} changes', { count })
        }
        // The one guarantee the review states (D22): one transaction everywhere; on MySQL, writes that triggers make to
        // non-transactional (MyISAM) tables are the exception, said here rather than in a second note.
        description={
          // The title already says Production and the verb; this names the database and states the one guarantee.
          environmentName
            ? engineIsMysql
              ? translate(
                  'plugins.database.review.togetherInMysql',
                  'Changes to {name} in {environment} apply together, or not at all, except writes that triggers make to MyISAM tables.',
                  { name: descriptor.label, environment: environmentName },
                )
              : translate(
                  'plugins.database.review.togetherIn',
                  'Changes to {name} in {environment} apply together, or not at all.',
                  { name: descriptor.label, environment: environmentName },
                )
            : engineIsMysql
              ? translate(
                  'plugins.database.review.togetherToMysql',
                  'Changes to {name} apply together, or not at all, except writes that triggers make to MyISAM tables.',
                  { name: descriptor.label },
                )
              : translate(
                  'plugins.database.review.togetherTo',
                  'Changes to {name} apply together, or not at all.',
                  { name: descriptor.label },
                )
        }
      />
      {/* Production is said once more, as its consequence (lab dbEdit/production: one amber line), with the
          Environment's backup under it on the title's text edge. */}
      {production ? <ContentInset>
        <Stack gap="small">
          <Status tone="attention" presentation="notice"
            label={translate('plugins.database.review.productionConsequence', 'This changes Production data.')}
            value={translate('plugins.database.review.productionConsequenceDetail', 'Customers see the result as soon as it’s applied.')} />
          {target ? host?.renderProductionBackup?.(target) : null}
        </Stack>
      </ContentInset> : null}
      <List
        rovingFocus={focusRequest ? { focusRequest } : {}}
        sections={review.map(group => ({
          key: JSON.stringify(group.relation),
          title: group.relation.name,
          description: changesLabel(group.rows.length, translate),
          data: group.rows.map(row => ({ relation: group.relation, row })),
        }))}
        keyForItem={({ relation, row }) => instance.draftKey({ targetKey: props.targetKey, relation, rowKey: row.rowKey })}
        renderItem={({ relation, row }) => (
          <ReviewRow
            relation={relation}
            targetKey={props.targetKey}
            editable={unknown === undefined}
            row={row}
            translate={translate}
            {...(rowConflict && outcome ? { conflict: { ...rowConflict, notice: outcome.text } } : {})}
            {...(refusedRow && refusedRow.rowKey === row.rowKey ? { refusal: {
              notice: refusedRow.constraint
                ? translate('plugins.database.apply.constraint', 'The database refused a change ({constraint}). Your changes are kept.',
                    { constraint: refusedRow.constraint })
                : translate('plugins.database.apply.refusedRow', 'The database refused this change. Your changes are kept.'),
              details: databaseFailureDetails(refusedRow.failure),
            } } : {})}
            onReload={(rowKey) => instance.reloadConflict({ targetKey: props.targetKey, relation, rowKey })}
            onTakeBack={(rowKey) => draft.takeBack({ targetKey: props.targetKey, relation, rowKey })}
          />
        )}
      />
      {writeSetup || (policyLifted ? null : unsureInsert
        ? <ErrorState layout="line" title={translate('plugins.database.review.unsureInsert',
            'A new row may already have been saved. Check the table, then take it back here. Add it again only if it’s missing.')} />
        : execution ? <Action.Failure execution={execution} />
        : !rowConflict && !refusedRow && outcome && outcome.tone !== 'success'
          ? <ErrorState layout="line" kind="error" title={outcome.text}
              details={refusal && 'failure' in refusal ? databaseFailureDetails(refusal.failure) : refusalCode} />
          : null)}
      {reloadFailure ? <Action.Failure execution={projectPluginActionRejectionV1(reloadFailure.error, translate)} /> : null}
      {refusalStands && policyRefusal && policy && target ? host?.renderEnvironmentAccessSettings?.({ target, policy }) : null}
      {/* The notice and the footer stand on the page's text edge, as the header and the rows above them do. */}
      <ContentInset>
      <Stack gap="large">
      {descriptor.endpointTrust === 'encrypted_unverified'
        ? <Text tone="secondary" value={translateUnverifiedServerNotice(translate)} />
        : null}
      <ModalCardFooterActions cancel={{ onPress: () => props.onClose() }}>
        {awaitingReload ? (
          <Button
            variant="primary"
            busy={reloading}
            title={reloadFailure
              ? translate('plugins.database.retry', 'Try again')
              : translate('plugins.database.review.reloadTable', 'Reload table')}
            onPress={() => void reloadTable()}
          />
        ) : unsureInsert ? null : <Action.Control
          {...apply}
          reviewedInput={reviewedInput}
          disabled={apply.disabled || !canWrite || (policyRefusal && refusalStands)}
          variant={refusalStands ? 'secondary' : 'primary'}
          title={
            production
              ? translate('plugins.database.review.applyProduction', 'Apply to Production')
              : total === 1
                ? translate('plugins.database.review.applyOne', 'Apply 1 change')
                : translate('plugins.database.review.applyCount', 'Apply {count} changes', { count })
          }
        />}
      </ModalCardFooterActions>
      </Stack>
      </ContentInset>
    </Stack>
  );
}
