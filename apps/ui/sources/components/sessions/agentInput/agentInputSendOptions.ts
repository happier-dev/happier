import type { MessageSendMode, SessionComposerSendMode } from '@/sync/domains/session/control/submitMode';
import type { NewSessionAfterSendMode } from '@/sync/domains/settings/registry/account/accountSessionCreationSettingDefinitions';
import { t } from '@/text';

export type AgentInputSendOptions = Readonly<{
    forceImmediate?: boolean;
    sendNextQueued?: boolean;
    deliveryIntent?: MessageSendMode;
    /** New-session composer: what follows this Send, overriding the "After sending" setting. */
    afterSend?: NewSessionAfterSendMode;
    structuredInputMetaOverrides?: Record<string, unknown>;
    inputTextOverride?: string;
}>;

export type AgentInputSendIntentOptions = Readonly<Pick<AgentInputSendOptions, 'forceImmediate' | 'deliveryIntent' | 'afterSend'>>;

export type AgentInputSendMenuItem = Readonly<{
    id: string;
    title: string;
    shortcut?: string;
    options: AgentInputSendIntentOptions;
}>;

export function getSessionSendModeTitle(mode: SessionComposerSendMode): string {
    return mode === 'agent_queue' ? t('session.pendingMessages.actions.steerNow')
        : mode === 'send' ? t('session.pendingMessages.actions.sendNow')
            : mode === 'interrupt' ? t('session.pendingMessages.actions.sendNowInterrupt') : t('agentInput.sendOptions.queue');
}

/** The one list behind the send menu and its tooltip: delivery modes in a Session, what follows in a new one. */
export function buildAgentInputSendMenuItems(input: Readonly<{
    modes?: readonly SessionComposerSendMode[];
    shortcuts?: Partial<Record<MessageSendMode, string>>;
    newSessionAfterSendMode?: NewSessionAfterSendMode;
    afterSendShortcut?: string;
}>): readonly AgentInputSendMenuItem[] {
    if (input.newSessionAfterSendMode) {
        const afterSend: NewSessionAfterSendMode = input.newSessionAfterSendMode === 'open' ? 'startAnother' : 'open';
        return [{
            id: afterSend,
            title: t(afterSend === 'startAnother' ? 'agentInput.sendOptions.sendAndStartAnother' : 'agentInput.sendOptions.sendAndOpen'),
            shortcut: input.afterSendShortcut,
            options: { afterSend },
        }];
    }
    return (input.modes ?? []).map((mode) => {
        const deliveryIntent = mode === 'send' ? 'agent_queue' : mode;
        return {
            id: mode,
            title: getSessionSendModeTitle(mode),
            shortcut: mode === 'send'
                ? (input.shortcuts?.agent_queue ?? input.shortcuts?.interrupt)
                : input.shortcuts?.[deliveryIntent],
            options: { deliveryIntent },
        };
    });
}
