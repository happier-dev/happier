import { detachedToolOutputStatusText } from './useDetachedToolOutput';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ToolCall } from '@happier-dev/session-core/messages';
import { isApprovalArtifactKindV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { isApprovalRequestV2TerminalStatus } from '@happier-dev/protocol/approvals/approvalRequestStatus';
import { bindContextualActionToolInput } from '@happier-dev/protocol/actions/actionToolContext';
import {
  isRecord,
  readHappierActionToolPayload,
} from '@happier-dev/protocol/actions/happierActionToolResult';

import {
  ActionApprovalFieldsCard,
  ApprovalTechnicalDetails,
} from '@/components/approvals/ActionApprovalFieldsCard';
import {
  describeActionResultFields,
  describeApprovalRequestFields,
} from '@/components/approvals/approvalFieldValues';
import {
  readHappierActionCallId,
  readHappierActionCallInput,
} from '@/components/sessions/transcript/references/happierActionToolResult';
import {
  readDecodedToolResult,
  resolveToolCallOutcome,
} from '@/components/tools/shell/presentation/resolveToolCallOutcome';
import { ToolError } from '@/components/tools/shell/presentation/ToolError';
import { resolveToolErrorSummary } from '@/components/tools/shell/presentation/resolveToolErrorSummary';
import { resolveToolActionFailure } from '@/components/tools/shell/presentation/resolveToolActionFailure';
import { resolveToolErrorDetailsDisplay } from '@/components/tools/shell/presentation/resolveToolInlineErrorDisplay';
import { readAcpToolResultText } from '@/components/tools/shell/presentation/toolResultDisplayText';
import type { DeclinedApprovalDisposition } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { formatApprovalStatusLabel, formatToolPermissionDecisionLabel, readApprovalArtifactDisplayStatus } from '@/components/approvals/approvalStatusLabel';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { CodeView } from '@/components/ui/media/CodeView';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { BotTemplatePreview } from '@/components/sessions/bots/templates/BotTemplatePreview';
import { useArtifact } from '@/sync/store/hooks';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useCopyToolApproval } from '../approvals/CopyToolApproval';

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return isRecord(value) && Object.keys(value).length === 0;
}

/** One row per field: a scalar reads as the row's value, a nested value as wrapped code under its name. */
// Returns the rows themselves (not a wrapper) so `ItemGroup` sees each one and draws its dividers.
function renderValueRows(value: unknown, testID: string): React.ReactNode {
  const props = { testID };
  if (isRecord(value)) {
    return Object.entries(value).map(([key, entry]) =>
          entry !== null && typeof entry === 'object' ? (
            <SectionContentRow key={key} testID={`${props.testID}:${key}`}>
              <View style={styles.block}>
                <Text style={styles.label}>{key}</Text>
                <CodeView code={JSON.stringify(entry, null, 2)} wrap />
              </View>
            </SectionContentRow>
          ) : (
            <Item
              key={key}
              testID={`${props.testID}:${key}`}
              title={key}
              subtitle={entry === undefined ? '' : String(entry)}
              subtitleLines={0}
              mode="info"
              showChevron={false}
            />
          ),
        );
  }
  const text =
    typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const looksStructured = typeof value !== 'string' || /^\s*[[{]/.test(value);
  return (
    <SectionContentRow testID={props.testID}>
      {looksStructured ? (
        <CodeView code={text} wrap />
      ) : (
        <Text selectable style={styles.text}>
          {text}
        </Text>
      )}
    </SectionContentRow>
  );
}

type ToolCallDetailsSectionsProps = Readonly<{
  tool: ToolCall;
  serverId?: string | null;
  sessionId?: string | null;
  declinedApproval?: DeclinedApprovalDisposition | null;
}>;

export const ToolCallDetailsSections = React.memo(function ToolCallDetailsSections(props: ToolCallDetailsSectionsProps) {
  const copyApproval = useCopyToolApproval();
  return copyApproval
    ? <CopyApprovalDetails approval={copyApproval} serverId={props.serverId ?? null} sessionId={props.sessionId} declinedApproval={props.declinedApproval ?? null} />
    : <GenericToolCallDetailsSections {...props} />;
});

function CopyApprovalDetails({ approval, serverId, sessionId, declinedApproval }: Readonly<{
  approval: NonNullable<ReturnType<typeof useCopyToolApproval>>;
  serverId: string | null;
  sessionId?: string | null;
  declinedApproval: DeclinedApprovalDisposition | null;
}>) {
  const router = useDestinationRouter();
  const { artifactId, botHref, content, failure, status } = approval;
  return <>
    <ItemGroup title={t('tools.structuredResult.result')} testID="tool-details-result">
      {botHref ? <Item testID="tool-details-copy-bot" title={t('runs.openSession')} onPress={() => router.push(botHref)} /> : null}
      {failure ? <Item testID="tool-details-failure-reason" title={failure.headline} subtitle={failure.reason ?? undefined}
        subtitleLines={0} mode="info" showChevron={false} /> : null}
      {failure && failure.technicalDetails.length > 0 ? <ApprovalTechnicalDetails lines={failure.technicalDetails} /> : null}
      <ApprovalRequestRow artifactId={artifactId} serverId={serverId} sessionId={sessionId} declinedApproval={declinedApproval}
        showRequestTitle={status !== null && status !== 'open'} />
    </ItemGroup>
    {content ? <BotTemplatePreview content={content} /> : null}
  </>;
}

/**
 * The structured body of the tool-details page for a call without a richer renderer of its own (an MCP or
 * Happier Action call, an unknown tool): what it was asked to do, then what came back — or, for a typed
 * refusal or failure, the reason in words with its code one disclosure away. The raw transport envelope
 * never leads; it stays in the page's Debug disclosure.
 */
const GenericToolCallDetailsSections = React.memo(
  function GenericToolCallDetailsSections(props: ToolCallDetailsSectionsProps) {
    const { tool } = props;
    const expiredOutput = tool.toolOutputAvailability?.status === 'expired' ? tool.toolOutputAvailability : null;
    const retainedReason = expiredOutput && tool.name === 'Bash' ? resolveToolErrorSummary(tool) : null;
    const actionId = readHappierActionCallId(tool.name, tool.input);
    const args = React.useMemo(
      () =>
        actionId
          ? bindContextualActionToolInput({
              actionId,
              input: readHappierActionCallInput(tool.name, tool.input),
              context: { defaultSessionId: props.sessionId },
            })
          : readHappierActionToolPayload(tool.input),
      [actionId, props.sessionId, tool.input, tool.name],
    );
    const outcome = React.useMemo(() => resolveToolCallOutcome(tool), [tool]);
    const actionFields = React.useMemo(
      () =>
        actionId
          ? describeApprovalRequestFields({ actionId, actionArgs: args,
              ...(outcome.kind === 'failure' ? { status: 'failed' as const }
                : tool.state === 'completed' ? { status: 'executed' as const } : {}) })
          : null,
      [actionId, args, outcome.kind, tool.state],
    );
    // Keep the returned approval reference navigable; the link reads its current status from the referenced approval.
    const failure = outcome.kind === 'failure' ? outcome.failure : null;
    // A settled call has nothing left to approve or deny: a field the review can't represent drops its
    // approval advice, and input with nothing representable reads as it was sent.
    const historyFields = React.useMemo(() => actionFields?.unrepresentable && (failure || tool.state === 'completed' || tool.state === 'error')
      ? { ...actionFields, rows: actionFields.rows.filter(row => row.kind !== 'unrepresentable') } : actionFields,
    [actionFields, failure, tool.state]);
    const failureMessage = failure?.message ?? null;
    const approvalRequest = actionId && outcome.kind === 'approval_requested' ? outcome : null;
    const pending = outcome.kind === 'pending' ? outcome : null;
    const decoded = React.useMemo(
      () => {
        if (outcome.kind !== 'status' || tool.state !== 'completed' || tool.result == null) return undefined;
        // The header says that the Action was stopped; its typed cancellation is no result to read.
        if (outcome.indicator === 'stopped' && resolveToolActionFailure(tool)) return undefined;
        if (!actionId) {
          const text = typeof tool.result === 'string' ? tool.result : readAcpToolResultText(tool.result);
          if (text !== null) return text;
        }
        return readDecodedToolResult(tool, actionId);
      },
      [actionId, outcome.kind, tool],
    );
    // An Action's result reads by meaning through the same owner as its arguments; raw keys stay in Debug.
    const resultFields = React.useMemo(
      () =>
        actionId && decoded !== undefined
          ? describeActionResultFields({ actionId, result: decoded, actionArgs: args })
          : null,
      [actionId, args, decoded],
    );
    const pendingDetails = React.useMemo(
      () =>
        pending
          ? (describeActionResultFields({ result: pending.details, actionArgs: args })?.rows ?? [])
              .filter((row) => row.kind === 'value')
              .map((row) => ({ key: row.path, label: row.title, value: row.value }))
          : [],
      [args, pending],
    );
    const showGenericInput = !(historyFields && historyFields.rows.length > 0) && !isEmptyValue(args);
    const inputValueRows = React.useMemo(
      () => (showGenericInput ? renderValueRows(args, 'tool-details-input-row') : null),
      [args, showGenericInput],
    );
    const failureTechnicalLines = React.useMemo(
      () =>
        failure
          ? [
              {
                key: 'failure-code',
                label: t('common.error'),
                value: failure.cause
                  ? `${failure.code} · ${failure.cause}`
                  : failure.code,
              },
            ]
          : null,
      [failure],
    );
    const showErrorResult =
      !expiredOutput
      && !failure
      && outcome.kind === 'status'
      && outcome.indicator === 'error'
      && tool.result != null
      && !formatToolPermissionDecisionLabel(tool.permission);
    const errorResultDisplay = React.useMemo(() => {
      if (!showErrorResult) return null;
      return resolveToolErrorDetailsDisplay(tool.result);
    }, [showErrorResult, tool.result]);
    const showDecodedResult =
      !expiredOutput
      && !failure
      && !showErrorResult
      && !pending
      && !approvalRequest
      && !resultFields
      && decoded !== undefined
      && !isEmptyValue(decoded);
    const decodedResultRows = React.useMemo(
      () => (showDecodedResult ? renderValueRows(decoded, 'tool-details-result-row') : null),
      [decoded, showDecodedResult],
    );

    return (
      <>
        {historyFields && historyFields.rows.length > 0 ? (
          <ActionApprovalFieldsCard
            presentation={historyFields}
            anatomy="page"
            serverId={props.serverId ?? null}
            exactSessionReads
          />
        ) : showGenericInput ? (
          <ItemGroup title={t('toolView.input')} testID="tool-details-input">
            {inputValueRows}
          </ItemGroup>
        ) : null}

        {expiredOutput ? (
          <ItemGroup title={t('tools.structuredResult.result')} testID="tool-details-result-expired">
            {retainedReason ? <Item title={retainedReason} mode="info" showChevron={false} /> : null}
            <Item
              title={detachedToolOutputStatusText(expiredOutput) ?? undefined}
              mode="info"
              showChevron={false}
            />
          </ItemGroup>
        ) : failure ? (
          <ItemGroup
            title={t('tools.structuredResult.result')}
            testID="tool-details-failure"
          >
            <Item
              testID="tool-details-failure-reason"
              title={
                failure.summary ??
                failureMessage ??
                (failure.outcome === 'refused'
                  ? t('toolView.actionOutcome.refusedReason')
                  : t('toolView.actionOutcome.failedReason'))
              }
              subtitle={
                failure.summary && failureMessage ? failureMessage : undefined
              }
              subtitleLines={0}
              mode="info"
              showChevron={false}
            />
            {failureTechnicalLines ? <ApprovalTechnicalDetails lines={failureTechnicalLines} /> : null}
          </ItemGroup>
        ) : showErrorResult && errorResultDisplay !== null ? (
          <ItemGroup
            title={t('tools.fullView.error')}
            testID="tool-details-error"
          >
            <SectionContentRow>
              <ToolError message={errorResultDisplay.text} unclamped={errorResultDisplay.reasonOnly} />
            </SectionContentRow>
          </ItemGroup>
        ) : pending ? (
          <ItemGroup
            title={t('tools.structuredResult.result')}
            testID="tool-details-result"
          >
            <Item
              testID="tool-details-pending"
              title={pending.confirmed ? t('toolView.pending.title') : t('toolView.pending.unknownTitle')}
              subtitle={pending.confirmed ? t('toolView.pending.description') : t('toolView.pending.unknownDescription')}
              subtitleLines={0}
              mode="info"
              showChevron={false}
            />
            {pendingDetails.length > 0 ? <ApprovalTechnicalDetails lines={pendingDetails} /> : null}
          </ItemGroup>
        ) : approvalRequest ? (
          <ItemGroup
            title={t('tools.structuredResult.result')}
            testID="tool-details-result"
          >
            <ApprovalRequestRow
              artifactId={approvalRequest.artifactId}
              serverId={props.serverId ?? null}
              sessionId={props.sessionId}
              declinedApproval={props.declinedApproval ?? null}
            />
          </ItemGroup>
        ) : resultFields ? (
          resultFields.rows.length > 0 ? (
            <ActionApprovalFieldsCard
              presentation={resultFields}
              anatomy="page"
              title={t('tools.structuredResult.result')}
              testID="tool-details-result"
              serverId={props.serverId ?? null}
              exactSessionReads
            />
          ) : (
            <ItemGroup
              title={t('tools.structuredResult.result')}
              testID="tool-details-result"
            >
              <Item
                testID="tool-details-result-empty"
                title={t('tools.fullView.noOutput')}
                mode="info"
                showChevron={false}
              />
            </ItemGroup>
          )
        ) : showDecodedResult ? (
          <ItemGroup
            title={t('tools.structuredResult.result')}
            testID="tool-details-result"
          >
            {decodedResultRows}
          </ItemGroup>
        ) : null}
      </>
    );
  },
);

/** The approval an Action asked for, opening that request where its decision lives. */
function ApprovalRequestRow(
  props: Readonly<{
    artifactId: string;
    serverId: string | null;
    sessionId?: string | null;
    declinedApproval: DeclinedApprovalDisposition | null;
    showRequestTitle?: boolean;
  }>,
) {
  const router = useDestinationRouter();
  const { artifactId, serverId, sessionId, declinedApproval, showRequestTitle } = props;
  const artifact = useArtifact(serverId && !showRequestTitle ? artifactId : null);
  const header = artifact?.header;
  const artifactHome = artifact?.sourceServerId ?? header?.serverIdentityId ?? header?.serverId;
  const settledStatus = artifact && serverId && typeof artifactHome === 'string'
    && areServerProfileIdentifiersEquivalent(artifactHome, serverId)
    && isApprovalArtifactKindV1(header?.kind) && isApprovalRequestV2TerminalStatus(header?.approvalStatus)
    ? readApprovalArtifactDisplayStatus(artifact) : null;
  const status = settledStatus ?? declinedApproval;
  const title = showRequestTitle ? t('detailPages.approval.requestTitle')
    : status ? formatApprovalStatusLabel(status) : t('toolView.approvalRequested.title');
  return (
    <Item
      testID="tool-details-approval-request"
      title={title}
      subtitle={showRequestTitle || status ? undefined : t('toolView.approvalRequested.description')}
      subtitleLines={0}
      onPress={
        serverId
          ? () => router.push(buildApprovalHref(artifactId, serverId, undefined, sessionId))
          : undefined
      }
      mode={serverId ? undefined : 'info'}
      showChevron={Boolean(serverId)}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  block: {
    gap: theme.space.s6,
  },
  label: {
    ...Typography.variant('body', 'semiBold'),
    color: theme.colors.text.primary,
  },
  text: {
    ...Typography.variant('body'),
    color: theme.colors.text.primary,
  },
}));
