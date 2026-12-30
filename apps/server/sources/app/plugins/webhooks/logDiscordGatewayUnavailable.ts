import { log } from '@/utils/logging/log';

export function logDiscordGatewayUnavailable(outcome:
    | { kind: 'terminal'; reason: string }
    | { kind: 'notReady'; failure: { reason: string } }
    | { kind: 'messageContentIntentRecoveryRequired' | 'blocked' | 'historyGap' },
): void {
    const reason = outcome.kind === 'notReady' ? outcome.failure.reason
        : outcome.kind === 'terminal' ? outcome.reason : outcome.kind;
    log({ module: 'webhooks', reason }, 'Home Discord Gateway unavailable');
}
