import * as React from 'react';
import { View } from 'react-native';
import type { AgentEvent } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';

/** One stored row of every kind that is about the owner's accounts, limits, tools or computer. */
export const OWNER_EVENTS = {
    accountSwitch: { type: 'connected-service-account-switch', serviceId: 'happier.agents/openai-codex', groupId: null, fromProfileId: 'acme-work', toProfileId: 'acme-home', reason: 'usage_limit' },
    switchAttempt: { type: 'connected-service-account-switch-attempt', ok: false, action: 'restart_requested', outcome: 'failed', errorCode: 'unknown' },
    switchDeferred: { type: 'connected-service-account-switch-deferral', policy: 'defer_until_idle' },
    switchDeferralDone: { type: 'connected-service-account-switch-deferral-completed', reason: 'idle' },
    switchDeferralSuperseded: { type: 'connected-service-account-switch-deferral-superseded' },
    stateSharing: { type: 'agent-state-sharing-degraded', serviceId: 'openai-codex', code: 'partial' },
    capability: { type: 'message', message: 'Acme tools couldn\'t start', capabilityNoticeV1: { v: 1, items: [{ kind: 'mcp_server', name: 'Acme tools', code: 'mcp_server_start_failed' }] } },
    computerSentence: { type: 'message', message: 'No tmux on studio-mac in /srv/acme' },
    draftWhileWorking: { type: 'terminal-composer-draft-blocked', reason: 'in_flight_steer' },
    launchOption: { type: 'runtime-config-outcome', runtime: 'codex', status: 'applied', message: 'set', changes: [{ key: 'launchOption', effective: '/srv/acme' }] },
} as const satisfies Record<string, unknown>;

/** Rows after which nobody answers until the owner's limit or sign-in is back. */
export const OWNER_WAITS = {
    quotaWait: { type: 'agent-quota-wait', serviceId: 'happier.agents/openai-codex', profileId: 'acme-work', resetAtMs: 1_800_000_000_000, reason: 'usage_limit' },
    terminalDraft: { type: 'terminal-composer-draft-blocked', reason: 'idle_draft_guard' },
    limitReached: { type: 'limit-reached', endsAt: 1_800_000_000 },
    usageLimitRetry: { type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled', serviceId: 'happier.agents/openai-codex', profileId: 'acme-work',
        groupId: 'team', reason: 'no_eligible_member', nextRetryAtMs: null, diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery',
            source: 'runtime_auth_recovery', diagnostics: { runtimeFailureKind: 'usage_limit' }, suggestedActions: ['retry'] } },
    signInRecovery: { type: 'connected-service-runtime-auth-recovery', status: 'dead_lettered', serviceId: 'happier.agents/openai-codex', profileId: 'acme-work' },
} as const satisfies Record<string, unknown>;

export const RECOVERED = { type: 'agent-quota-recovered', serviceId: 'happier.agents/openai-codex', profileId: 'acme-work', reason: 'reset' };

export const eventRow = (id: string, event: unknown, localId: string | null = null): Message =>
    ({ kind: 'agent-event', id, localId, createdAt: 1, event: event as AgentEvent }) as Message;
export const textRow = (id: string, kind: 'user-text' | 'agent-text', meta?: unknown): Message =>
    ({ kind, id, localId: null, createdAt: 1, text: id, ...(meta ? { meta } : {}) }) as Message;

type Modules = Readonly<{
    filter: typeof import('./runtimeIssueRepeatProjection').filterVisibleTranscriptMessageIds;
    Row: typeof import('./TranscriptEventRow').TranscriptEventRow;
}>;

/** The event rows a transcript of these messages draws, decided by the transcript's own row filter. */
export function drawnEventRows({ filter, Row }: Modules, messages: readonly Message[]) {
    const byId = Object.fromEntries(messages.map(message => [message.id, message]));
    return <View>{filter(messages.map(message => message.id), byId).map(id => {
        const message = byId[id]!;
        return message.kind === 'agent-event' ? <Row key={id} event={message.event} localId={message.localId} sessionId="s1" serverId="https://home.example.test" /> : null;
    })}</View>;
}
