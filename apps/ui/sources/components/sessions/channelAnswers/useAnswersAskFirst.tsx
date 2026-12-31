import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useSessionAnswerConsent, type SessionAnswerConsentResult } from '@/hooks/approvals/useSessionAnswerConsent';
import { useSessionApprovalConsents } from '@/hooks/approvals/useSessionApprovalConsents';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

import { allowsAnswersWithoutAsking } from './channelAnswerModel';

/** Whether answers of this Session still go out without asking, and the one press that ends it. */
export function useAnswersAskFirst(target: SessionAddress, testID: string) {
    const { state } = useSessionApprovalConsents(target);
    const { ready, press } = useSessionAnswerConsent(target);
    return useAnswersAskFirstState({ testID, ready, press: () => press({ mode: 'ask_first' }),
        allowed: state.status === 'ready' && allowsAnswersWithoutAsking(state.rows) });
}

/** The press and what it says, apart from where the Session's permission is kept. */
export function useAnswersAskFirstState(input: Readonly<{
    testID: string; allowed: boolean; ready: boolean; press: () => Promise<SessionAnswerConsentResult>;
}>) {
    const { allowed, ready, press } = input;
    const [busy, setBusy] = React.useState(false);
    const [stage, setStage] = React.useState<'done' | 'consent' | 'instructions' | 'answer' | null>(null);
    const askFirst = async () => {
        setBusy(true);
        try {
            const result = await press();
            setStage(result.ok ? 'done' : result.stage);
        } finally {
            setBusy(false);
        }
    };
    return {
        allowed,
        /** What the press did, or what of it didn't work. */
        said: stage === null ? null : stage === 'done' || stage === 'answer' ? t('channelAnswer.takenBack')
            : stage === 'consent' ? t('channelAnswer.askFirstFailed') : t('channelAnswer.sentenceStays'),
        // A sentence that couldn't be removed keeps the press, although nothing goes out by itself any more.
        button: ready && (allowed ? stage !== 'done' : stage === 'instructions') ? (
            <RoundButton testID={input.testID} size="small" display="inverted" title={t('channelAnswer.askFirst')}
                loading={busy} disabled={busy} onPress={() => { void askFirst(); }} />
        ) : null,
    };
}
