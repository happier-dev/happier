import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { MessageView } from '@/components/sessions/transcript/MessageView';
import { filterVisibleTranscriptMessageIds } from '@/components/sessions/transcript/events/runtimeIssueRepeatProjection';
import { TranscriptMarkerRow } from '@/components/sessions/transcript/markers/TranscriptMarkerRow';
import { SessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { SessionUsageLimitRecoveryBanner } from '@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner';
import { buildSessionUsageLimitRecoveryPresentation } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryPresentation';
import { translateUsageLimitRecoveryPresentationKey } from '@/components/sessions/usageLimitRecovery/translateUsageLimitRecoveryPresentationKey';
import { Text } from '@/components/ui/text/Text';
import { useDemoMessages } from '@/hooks/session/useDemoMessages';

/**
 * Dev-only: Session failure and recovery states that live sessions rarely reach on demand — typed
 * transcript failure rows (model not found, Team refusal, Team reconnect, Team model reset, usage limit, Agent sign-in),
 * an Agent Action refused before any Ask, the receipt of an approved Action whose run failed,
 * the quota card, and the Terminal tool card title. Every frame mounts the real owner with fixture data.
 * `?only=transcript|quota|limit|pool` renders one section; `limit` is one chat that met its limit, with the card for each kind of wait,
 * and `pool` one whose accounts are all used up, with every row the computer writes about that wait.
 */
function runtimeRow(
  nowMs: number,
  id: string,
  offsetMs: number,
  text: string,
  issue: Record<string, unknown>,
): Message {
  const normalized = normalizeRawMessage(id, id, nowMs - offsetMs, {
    role: 'agent',
    content: {
      type: 'acp',
      agentId: 'codex',
      data: { type: 'message', message: text },
    },
    meta: {
      source: 'runtime',
      runtimeIssueV1: {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        occurredAt: nowMs - offsetMs,
        ...issue,
      },
    },
  });
  return {
    kind: 'agent-text',
    id,
    localId: null,
    createdAt: nowMs - offsetMs,
    text,
    meta: normalized?.meta,
  };
}

function userRow(nowMs: number, id: string, offsetMs: number, text: string): Message {
  return {
    kind: 'user-text',
    id,
    localId: null,
    createdAt: nowMs - offsetMs,
    text,
  };
}

function terminalCall(
  nowMs: number,
  id: string,
  offsetMs: number,
  command: string[],
  output: string,
): Message {
  return {
    id,
    localId: null,
    createdAt: nowMs - offsetMs,
    kind: 'tool-call',
    children: [],
    tool: {
      name: 'Bash',
      state: 'completed',
      input: { command },
      result: { stdout: output, exit_code: 0 },
      createdAt: nowMs - offsetMs,
      startedAt: nowMs - offsetMs,
      completedAt: nowMs - offsetMs + 400,
      description: 'execute',
    },
  };
}

function buildTranscript(nowMs: number): Message[] {
  return [
    userRow(
      nowMs,
      'ask-tests',
      9 * 60_000,
      'Run the checkout tests and tell me what fails.',
    ),
    terminalCall(
      nowMs,
      'terminal-pwd',
      8 * 60_000,
      ['/bin/bash', '-lc', 'pwd'],
      '/Users/maya/code/checkout-web\n',
    ),
    terminalCall(
      nowMs,
      'terminal-quoted',
      7 * 60_000,
      ['/bin/zsh', '-lc', 'pnpm vitest run src/cart --reporter=dot'],
      '  42 passed (3.1s)\n',
    ),
    runtimeRow(
      nowMs,
      'model-not-found',
      6 * 60_000,
      'codex turn failed: Codex app-server turn failed.',
      {
        code: 'provider_model_not_found',
        source: 'agent_session_error',
        agentId: 'codex',
        failureCause: {
          code: 'provider_model_not_found',
          phase: 'turn',
          failureReason: 'unclassified_provider_error',
          providerErrorCode: 'model_not_found',
        },
      },
    ),
    runtimeRow(
      nowMs,
      'model-change-refused',
      5.5 * 60_000,
      'Custom ACP Agent turn failed: Native model transition requires restart: native_model_restart_required; service=qa-cp1-peer',
      {
        code: 'session_model_transition_apply_failed',
        source: 'agent_session_error',
        agentId: 'custom-acp',
        sanitizedPreview: 'Native model transition requires restart: native_model_restart_required; service=qa-cp1-peer',
        failureCause: {
          phase: 'turn',
          failureReason: 'unclassified_provider_error',
          providerErrorCode: -32000,
          providerErrorMessage: 'Native model transition requires restart: native_model_restart_required; service=qa-cp1-peer',
        },
      },
    ),
    runtimeRow(
      nowMs,
      'team-model-not-restored',
      5.25 * 60_000,
      'Codex turn failed: Provider session failed',
      {
        code: 'session_model_transition_team_account_not_restored',
        source: 'agent_session_error',
        agentId: 'codex',
        failureCause: { code: 'provider_endpoint_unauthorized', phase: 'turn_start', failureReason: 'unknown' },
      },
    ),
    runtimeRow(
      nowMs,
      'team-denied',
      5 * 60_000,
      'Shared Team credential refused the request',
      {
        code: 'team_credential',
        source: 'team_credential',
        teamCredential: {
          v: 1,
          resourceId: 'design-team-openai',
          reasonCode: 'resource_forbidden',
        },
      },
    ),
    runtimeRow(
      nowMs,
      'team-reconnect',
      4 * 60_000,
      'Shared Team credential refused the request',
      {
        code: 'team_credential',
        source: 'team_credential',
        teamCredential: {
          v: 1,
          resourceId: 'design-team-openai',
          reasonCode: 'connected_service_credential_reconnect_required',
        },
      },
    ),
    runtimeRow(
      nowMs,
      'team-model-reset',
      3.5 * 60_000,
      'codex turn failed: Runner daemon authority is unavailable.',
      {
        code: 'team_credential_binding_not_current',
        source: 'dependency_failure',
        agentId: 'codex',
      },
    ),
    runtimeRow(
      nowMs,
      'usage-limit',
      3 * 60_000,
      'codex turn failed: Usage limit reached',
      {
        code: 'usage_limit',
        source: 'usage_limit',
        agentId: 'codex',
        sanitizedPreview:
          'Codex usage limit reached. Try another connected account or try again after your limit resets.',
        usageLimit: {
          v: 1,
          resetAtMs: nowMs + 3 * 3_600_000,
          retryAfterMs: null,
          quotaScope: 'account',
          recoverability: 'wait',
        },
      },
    ),
    runtimeRow(
      nowMs,
      'agent-sign-in',
      2 * 60_000,
      'codex turn failed: The Provider endpoint requires a credential.',
      {
        code: 'provider_endpoint_auth_required',
        source: 'auth_error',
        agentId: 'codex',
      },
    ),
    failedActionCall(
      nowMs,
      'action-refused-before-ask',
      90_000,
      'workspace.tabs.open',
      'workspace_destination_unavailable',
    ),
    approvalResultRow(nowMs, 'approval-failed-run', 60_000, 'browser.workspace.open', {
      status: 'approved',
      execution: { executedAtMs: nowMs - 60_000, ok: false, errorCode: 'runtime_action_disabled' },
    }),
  ];
}

/** An Agent's Happier Action call that failed before any Ask (the transcript tool row). */
function failedActionCall(nowMs: number, id: string, offsetMs: number, actionId: string, errorCode: string): Message {
  const text = JSON.stringify({ ok: false, errorCode, error: errorCode });
  return {
    id,
    localId: null,
    createdAt: nowMs - offsetMs,
    kind: 'tool-call',
    children: [],
    tool: {
      name: 'mcp__happier__action_execute',
      state: 'error',
      input: { actionId, input: {} },
      result: { content: [{ type: 'text', text }], structuredContent: null, text, isError: true,
        _mcp: { serverId: 'happier', toolId: 'action_execute' } },
      createdAt: nowMs - offsetMs,
      startedAt: nowMs - offsetMs,
      completedAt: nowMs - offsetMs + 300,
      description: null,
    },
  };
}

/** The decided approval's result, delivered to the requesting Session as host input (its quiet receipt). */
function approvalResultRow(nowMs: number, id: string, offsetMs: number, actionId: string, payload: Record<string, unknown>): Message {
  return {
    kind: 'user-text',
    id,
    localId: `approval-result:${id}`,
    createdAt: nowMs - offsetMs,
    text: JSON.stringify({ actionId, ...payload }),
    meta: { happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' } },
  } as Message;
}

function buildQuotaIssue(nowMs: number) {
  return SessionRuntimeIssueV1Schema.parse({
    v: 1,
    scope: 'primary_session',
    status: 'failed',
    code: 'usage_limit',
    source: 'usage_limit',
    occurredAt: nowMs - 60_000,
    agentId: 'codex',
    usageLimit: {
      v: 1,
      resetAtMs: nowMs + 2 * 3_600_000 + 14 * 60_000,
      retryAfterMs: null,
      quotaScope: 'account',
      recoverability: 'switch_account',
      connectedService: {
        serviceId: 'openai-codex',
        profileId: 'work',
        groupId: 'team',
        groupExhausted: false,
      },
    },
  });
}

function buildLimitIssue(nowMs: number, kind: 'reset' | 'no reset' | 'credit' | 'key cap') {
  return SessionRuntimeIssueV1Schema.parse({
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
    occurredAt: nowMs - 60_000, agentId: 'claude',
    ...(kind === 'credit' ? { failureCause: { phase: 'turn', failureReason: 'usage_limit', httpStatus: 400, providerErrorCode: 'billing_error' } } : {}),
    usageLimit: { v: 1, quotaScope: 'account', retryAfterMs: null, ...(kind === 'reset'
      ? { recoverability: 'wait', resetAtMs: nowMs + 3 * 3_600_000 }
      : kind === 'no reset' ? { recoverability: 'wait', resetAtMs: null }
      : { recoverability: 'manual', resetAtMs: null, recoveryDecision: 'manual_intervention' }) },
  });
}

/** The refused account resets later than the pool tries again. */
function buildUsedUpPool(nowMs: number) {
  const serviceId = 'happier.agent.claude/claude-subscription';
  const retryAtMs = nowMs + 3 * 3_600_000;
  const issue = SessionRuntimeIssueV1Schema.parse({ ...buildLimitIssue(nowMs, 'reset'), usageLimit: {
    v: 1, quotaScope: 'account', retryAfterMs: null, resetAtMs: retryAtMs + 11 * 60_000, recoverability: 'switch_account',
    connectedService: { serviceId, profileId: 'work', groupId: 'team' } } });
  const event = (id: string, value: Record<string, unknown>) =>
    ({ kind: 'agent-event', id, localId: null, createdAt: nowMs - 60_000, event: value }) as Message;
  return { issue, retryAtMs, transcript: [
    userRow(nowMs, 'pool-ask', 3 * 60_000, 'Tidy the checkout tests and push the branch.'),
    runtimeRow(nowMs, 'pool-line', 60_000, 'Usage limit reached', issue),
    event('pool-quota', { type: 'agent-quota-wait', serviceId, resetAtMs: retryAtMs, reason: 'connected_service_group_quota_exhausted' }),
    event('pool-no-other', { type: 'message', message: 'No other account in this pool can be used right now. Waiting for one to become available.' }),
    event('pool-retry', { type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled', serviceId, profileId: 'work', groupId: 'team',
      reason: 'no_eligible_member', nextRetryAtMs: retryAtMs, diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery',
        source: 'runtime_auth_recovery', retryable: true, diagnostics: { runtimeFailureKind: 'usage_limit' }, suggestedActions: ['retry'] } }),
  ] };
}

function buildLimitedTranscript(nowMs: number): Message[] {
  return [
    userRow(nowMs, 'limit-ask', 3 * 60_000, 'Tidy the checkout tests and push the branch.'),
    runtimeRow(nowMs, 'limit-line', 60_000, 'Usage limit reached', buildLimitIssue(nowMs, 'reset')),
    {
      kind: 'agent-event', id: 'limit-retry', localId: null, createdAt: nowMs - 60_000,
      event: { type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled', serviceId: 'claude', profileId: 'work',
        nextRetryAtMs: nowMs + 3 * 3_600_000, diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery',
          source: 'runtime_auth_recovery', retryable: true, diagnostics: { runtimeFailureKind: 'usage_limit' }, suggestedActions: ['retry'] } },
    } as Message,
  ];
}

type SessionStatesFixture = Readonly<{
  nowMs: number;
  transcript: Message[];
  quotaIssue: ReturnType<typeof buildQuotaIssue>;
  limited: Message[];
  limitIssues: Readonly<Record<'reset' | 'no reset' | 'credit' | 'key cap', ReturnType<typeof buildLimitIssue>>>;
  pool: ReturnType<typeof buildUsedUpPool>;
}>;

let cachedSessionStatesFixture: SessionStatesFixture | null = null;

function getSessionStatesFixture(): SessionStatesFixture {
  if (cachedSessionStatesFixture) return cachedSessionStatesFixture;
  const nowMs = Date.now();
  cachedSessionStatesFixture = {
    nowMs,
    transcript: buildTranscript(nowMs),
    quotaIssue: buildQuotaIssue(nowMs),
    limited: buildLimitedTranscript(nowMs),
    limitIssues: {
      reset: buildLimitIssue(nowMs, 'reset'),
      'no reset': buildLimitIssue(nowMs, 'no reset'),
      credit: buildLimitIssue(nowMs, 'credit'),
      'key cap': buildLimitIssue(nowMs, 'key cap'),
    },
    pool: buildUsedUpPool(nowMs),
  };
  return cachedSessionStatesFixture;
}

function QuotaFrame(props: Readonly<{ mode: 'ask' | 'auto_wait'; nowMs: number; quotaIssue: SessionStatesFixture['quotaIssue'];
  wait?: 'waiting' | 'cancelled'; onlyAccount?: boolean; poolRetryAtMs?: number }>) {
  const resetAtMs = props.quotaIssue.usageLimit?.resetAtMs ?? null;
  const presentation = buildSessionUsageLimitRecoveryPresentation({
    featureEnabled: true,
    lastRuntimeIssue: props.quotaIssue,
    latestTurnStatus: 'failed',
    recoveryState: props.wait ? { status: props.wait, issueFingerprint: buildUsageLimitIssueFingerprint(props.quotaIssue),
      armedAtMs: props.nowMs, runtimeAuthRecoveryAttemptId: 'attempt', resetAtMs,
      nextCheckAtMs: props.wait === 'waiting' ? props.poolRetryAtMs ?? resetAtMs : null, attemptCount: 0,
      ...(props.poolRetryAtMs === undefined ? {} : { lastProbeError: 'no_eligible_member', selectedAuth: { kind: 'group' as const,
        serviceId: 'happier.agent.claude/claude-subscription', groupId: 'team', profileId: 'work' } }) } : null,
    machineReachable: true,
    checkNowSupported: true,
    nowMs: props.nowMs,
    settings: { v: 1, mode: props.mode },
    translate: translateUsageLimitRecoveryPresentationKey,
  });
  if (!presentation)
    return <Text>No quota presentation for this fixture.</Text>;
  const { banner } = presentation;
  return (
    <SessionUsageLimitRecoveryBanner
      runtimeIssue={props.quotaIssue}
      accountLabel="Work (maya@northwind.dev)"
      waiting={presentation.waiting}
      deliveryRecovery={props.wait && !props.onlyAccount ? 'choose_account' : null}
      onUseAnotherAccount={props.onlyAccount ? undefined : () => {}}
      accountRecoveryIsPrimary={banner.mode === 'switch_account_now'}
      temporaryThrottle={banner.temporaryThrottle}
      resetAtMs={banner.resetAtMs}
      exhaustedPool={banner.exhaustedPool}
      onSwitchAccountNow={() => {}}
      testID={banner.testID}
      actionTestID={banner.actionTestID}
      title={banner.title}
      body={banner.body}
      actionLabel={banner.actionLabel}
      actionAccessibilityLabel={banner.actionAccessibilityLabel}
      disabled={banner.actionsDisabled}
      onActionPress={() => {}}
      secondaryActions={banner.secondaryActions.map((action) => ({
        key: action.kind,
        accessibilityLabel: action.accessibilityLabel,
        label: action.label,
        testID: action.testID,
        disabled: banner.actionsDisabled,
        onPress: () => {},
      }))}
    />
  );
}

export default function SessionStatesDevScreen() {
  const params = useLocalSearchParams<{ only?: string }>();
  const only = typeof params.only === 'string' ? params.only : null;
  const fixture = getSessionStatesFixture();
  const source = useDemoMessages(fixture.transcript);
  const messagesById = source.useMessagesById();
  const limitedSource = useDemoMessages(fixture.limited);
  const limitedById = limitedSource.useMessagesById();
  const poolSource = useDemoMessages(fixture.pool.transcript);
  const poolById = poolSource.useMessagesById();
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      {only === null || only === 'transcript' ? (
        <SessionTranscriptSourceProvider source={source}>
          <View style={styles.section}>
            {fixture.transcript.map((message) => (
              <MessageView
                key={message.id}
                message={message}
                metadata={null}
                sessionId={source.sessionId}
                getMessageById={(id: string): Message | null =>
                  messagesById[id] ?? null
                }
              />
            ))}
          </View>
        </SessionTranscriptSourceProvider>
      ) : null}
      {only === null || only === 'quota' ? (
        <View style={styles.section}>
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.quotaIssue} />
          <QuotaFrame mode="auto_wait" nowMs={fixture.nowMs} quotaIssue={fixture.quotaIssue} />
        </View>
      ) : null}
      {only === null || only === 'limit' ? (
        <View style={styles.section}>
          <SessionTranscriptSourceProvider source={limitedSource}>
            {filterVisibleTranscriptMessageIds(fixture.limited.map(message => message.id), limitedById).map(id => limitedById[id]
              ? <MessageView key={id} message={limitedById[id]} metadata={null} sessionId={limitedSource.sessionId}
                getMessageById={(messageId: string): Message | null => limitedById[messageId] ?? null} />
              : null)}
            <TranscriptMarkerRow marker={{ type: 'turn-end', outcome: 'limited', durationMs: 14_000, joinsChanges: false }} />
          </SessionTranscriptSourceProvider>
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.limitIssues.reset} wait="waiting" onlyAccount />
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.limitIssues.reset} wait="waiting" />
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.limitIssues.credit} wait="waiting" onlyAccount />
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.limitIssues.credit} wait="waiting" />
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.limitIssues['key cap']} onlyAccount />
          <QuotaFrame mode="ask" nowMs={fixture.nowMs} quotaIssue={fixture.limitIssues['no reset']} onlyAccount />
        </View>
      ) : null}
      {only === null || only === 'pool' ? (
        <View style={styles.section}>
          <SessionTranscriptSourceProvider source={poolSource}>
            {filterVisibleTranscriptMessageIds(fixture.pool.transcript.map(message => message.id), poolById).map(id => poolById[id]
              ? <MessageView key={id} message={poolById[id]} metadata={null} sessionId={poolSource.sessionId}
                getMessageById={(messageId: string): Message | null => poolById[messageId] ?? null} />
              : null)}
          </SessionTranscriptSourceProvider>
          <QuotaFrame mode="auto_wait" nowMs={fixture.nowMs} quotaIssue={fixture.pool.issue} wait="waiting" poolRetryAtMs={fixture.pool.retryAtMs} />
          <QuotaFrame mode="auto_wait" nowMs={fixture.nowMs} quotaIssue={fixture.pool.issue} wait="waiting" poolRetryAtMs={fixture.pool.retryAtMs} onlyAccount />
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, backgroundColor: theme.colors.surface.base },
  content: { paddingVertical: theme.space.s20, alignItems: 'center' },
  section: {
    width: '100%',
    maxWidth: 820,
    gap: theme.space.s16,
    paddingHorizontal: theme.space.s16,
    marginBottom: theme.space.s32,
  },
}));
