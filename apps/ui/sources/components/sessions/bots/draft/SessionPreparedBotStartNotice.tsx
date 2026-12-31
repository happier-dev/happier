import * as React from 'react';
import { SessionDraftAddressV2Schema } from '@happier-dev/protocol/drafts/sessionDraftsV2';

import { useDestinationFocusSignal, useDestinationPresentation } from '@/components/appShell/workspace/destinationInstanceContext';
import { useDestinationParamsSelector, useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useNewSessionDraftPresentation } from '@/components/sessions/new/hooks/useNewSessionDraftPresentation';
import { releaseNewSessionDraftLaunchAttempt } from '@/components/sessions/new/modules/newSessionDraftLifecycle';
import { useMountedShouldContinue } from '@/hooks/ui/useMountedShouldContinue';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

import { BotDraftStartNotice } from './BotDraftNeedsStrip';
import { usePreparedBotStartReceipt } from './usePreparedBotStartReceipt';

type DestinationParams = Readonly<Record<string, string | string[] | undefined>>;

function readSourceDraftId(params: DestinationParams): string | null {
    if (typeof params.preparedBotDraftId !== 'string') return null;
    const parsed = SessionDraftAddressV2Schema.safeParse({ kind: 'newSession', draftId: params.preparedBotDraftId });
    return parsed.success && parsed.data.kind === 'newSession' ? parsed.data.draftId : null;
}

function readSourceDraftServerId(params: DestinationParams): string | null {
    return typeof params.preparedBotDraftServerId === 'string' ? params.preparedBotDraftServerId : null;
}

function readSourceDraftAccountId(params: DestinationParams): string | null {
    return typeof params.preparedBotDraftAccountId === 'string' ? params.preparedBotDraftAccountId : null;
}

function sameWaitingComputer(left: MachinePresenceSummary, right: MachinePresenceSummary): boolean {
    return left.sentenceName === right.sentenceName && left.presenceOnline === right.presenceOnline;
}

type WaitingChat = Readonly<{ sessionId: string; account: ServerAccountScopeLifetime }>;

export function SessionPreparedBotStartNotice(props: WaitingChat) {
    const draftId = useDestinationParamsSelector(readSourceDraftId);
    return draftId ? <PreparedBotStartInChat key={draftId} {...props} draftId={draftId} /> : null;
}

function PreparedBotStartInChat({ sessionId, account, draftId }: WaitingChat & Readonly<{ draftId: string }>) {
    const draftServerId = useDestinationParamsSelector(readSourceDraftServerId);
    const draftAccountId = useDestinationParamsSelector(readSourceDraftAccountId);
    const sourceHome = useServerCredentialAccountScopeBinding(draftServerId);
    const draftAccount = draftServerId
        ? sourceHome.binding?.scope.accountId === draftAccountId ? sourceHome.binding : null
        : account;
    const router = useDestinationRouter();
    const isFocused = useDestinationFocusSignal();
    const presented = useDestinationPresentation();
    const isMounted = useMountedShouldContinue();
    const draft = useNewSessionDraftPresentation(presented ? (draftAccount?.scope ?? null) : null, draftId);
    const requestId = draft?.launchUserAttemptId ?? null;
    const receipt = usePreparedBotStartReceipt(presented ? account.scope : null, requestId, false);
    const start = receipt.start?.sessionId === sessionId ? receipt.start : null;
    const waiting = start?.waiting;
    const resendRequired = start?.resendRequired;
    const presence = useMachinePresenceSummary(account.scope.serverId, waiting?.machineId ?? null, account, sameWaitingComputer);
    const withdrawing = React.useRef(false);

    if ((!waiting && !resendRequired) || !requestId || !draftAccount) return null;
    const source = draftAccount.scope;
    const withdraw = async () => {
        if (withdrawing.current || !draftAccount.isCurrent()) return;
        withdrawing.current = true;
        try {
            if (!await receipt.withdraw() || !draftAccount.isCurrent()) return;
            releaseNewSessionDraftLaunchAttempt({ scope: source, draftId, launchUserAttemptId: requestId });
            if (isMounted() && isFocused.get()) {
                router.replace({
                    pathname: '/new',
                    params: { draftId, draftServerId: source.serverId, draftAccountId: source.accountId },
                });
            }
        } finally {
            withdrawing.current = false;
        }
    };
    return <BotDraftStartNotice start={{
        computerName: presence.sentenceName ?? getMachineSentenceName(null),
        ...(presence.presenceOnline === false ? { offline: true } : {}),
        ...(waiting ? { waiting: { machineId: waiting.machineId, withdraw: () => { void withdraw(); } } } : {}),
        ...(resendRequired ? { resendRequired: { reason: resendRequired, withdraw: () => { void withdraw(); } } } : {}),
        computers: [],
    }} />;
}
