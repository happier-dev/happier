import * as React from 'react';
import { usePluginHostApi, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import type { TriageEntryRefV1, TriageSourceInstanceIdV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageCommentFixHostV1, TriageCommentFixResultV1, TriagePullRequestCommentFixV1 } from '@happier-dev/triage-sources/ui';

import type { TriageEntrySessionStartControllerV1 } from '../../sessions/entrySessionStartController.js';
import { buildTriageCommentFixEvidence, runTriageCommentFix, triageCommentFixKey } from '../../sessions/failedCheckFix.js';
import { readTriageFailedCheckTarget, type TriageFailedCheckTargetRead } from '../../sessions/failedCheckFixTarget.js';
import { describeTriageFixChoiceRefusal, describeTriageFixDelivery } from './failedCheckFixLead.js';

type ResolveAndStart = TriageEntrySessionStartControllerV1['resolveAndStart'];
type StartResolution = Awaited<ReturnType<Parameters<ResolveAndStart>[0]>>;

type Offer = Readonly<{
    entryRef: TriageEntryRefV1;
    sourceInstanceId: TriageSourceInstanceIdV1;
    pullRequestUrl?: string;
    /** The entry's one start claim, which its Fix and its failed checks use too. */
    resolveAndStart: ResolveAndStart;
    /** Opens the choice of who fixes it with these words; a sentence says why there is none. */
    resolveChoice(words: string, evidence: SessionInputForgeEvidenceV1): Promise<StartResolution | string>;
}>;

/** Comments go to the Session behind the pull request, as its failed checks do; nobody known means the person chooses. */
export function useTriageCommentFixOwner(offer: Offer | null): TriageCommentFixHostV1 | null {
    const host = usePluginHostApi();
    const text = usePluginTranslation();
    const serverId = useSurfaceContext().accountScope?.serverId;
    const latest = React.useRef(offer);
    latest.current = offer;
    const key = offer === null ? null : JSON.stringify([serverId, offer.sourceInstanceId, offer.entryRef, offer.pullRequestUrl]);
    const [requested, setRequested] = React.useState<string | null>(null);
    const activate = React.useCallback(() => setRequested(key), [key]);
    const [known, setKnown] = React.useState<Readonly<{ key: string; read: TriageFailedCheckTargetRead }> | null>(null);
    const target = React.useRef<Readonly<{ key: string; read: Promise<TriageFailedCheckTargetRead> }> | null>(null);
    /** Sends whose arrival isn't known: a refused repeat must not start somebody else on the same comments. */
    const unsettled = React.useRef(new Set<string>());

    const readTarget = React.useCallback((forKey: string, from: Offer, signal: AbortSignal) => {
        const read = readTriageFailedCheckTarget(host, {
            entryRef: from.entryRef, sourceInstanceId: from.sourceInstanceId,
            ...(from.pullRequestUrl === undefined ? {} : { pullRequestUrl: from.pullRequestUrl }),
            ...(serverId === undefined ? {} : { serverId }),
        }, signal).catch((): TriageFailedCheckTargetRead => ({ unread: true }));
        target.current = { key: forKey, read };
        return read;
    }, [host, serverId]);
    React.useEffect(() => {
        const from = latest.current;
        if (key === null || requested !== key || from === null) return;
        const lifetime = new AbortController();
        void readTarget(key, from, lifetime.signal).then(read => { if (!lifetime.signal.aborted) setKnown({ key, read }); });
        return () => { lifetime.abort(); target.current = null; };
    }, [key, readTarget, requested]);

    const send = React.useCallback(async (fix: TriagePullRequestCommentFixV1): Promise<TriageCommentFixResultV1> => {
        const from = latest.current;
        const refused = (reason: string): TriageCommentFixResultV1 => ({ status: 'failed', message: describeTriageFixChoiceRefusal(reason, text) });
        if (from === null || key === null) return refused('unavailable');
        let result: TriageCommentFixResultV1 = refused('unavailable');
        await from.resolveAndStart(async () => {
            const read = await (target.current?.key === key ? target.current.read : readTarget(key, from, new AbortController().signal));
            const maker = read !== null && 'sessionId' in read ? read : null;
            const sendKey = triageCommentFixKey(fix);
            const outcome = await runTriageCommentFix({ fix, text, target: maker, execute: host.executeAction.bind(host), ...(serverId === undefined ? {} : { serverId }) });
            if (outcome.kind === 'sent' || outcome.kind === 'atWork') {
                unsettled.current.delete(sendKey);
                result = { status: 'done' };
                return null;
            }
            if (outcome.kind === 'failed' || unsettled.current.has(sendKey)) {
                const delivery = outcome.kind === 'failed' ? outcome.delivery : 'unknown';
                unsettled.current.add(sendKey);
                result = { status: 'uncertain', message: describeTriageFixDelivery({ reason: ('reason' in outcome ? outcome.reason : undefined) ?? 'unavailable', delivery }, maker?.agentLabel, text) };
                return null;
            }
            const choice = await from.resolveChoice(fix.words, buildTriageCommentFixEvidence(fix, text));
            if (typeof choice === 'string') { result = { status: 'failed', message: choice }; return null; }
            // The entry says by itself what stands in the way of a start, such as work already on it.
            result = choice === null || choice.kind === 'ready' ? { status: 'done' } : refused(choice.kind);
            return choice?.kind === 'ready' ? choice : null;
        });
        return result;
    }, [host, key, readTarget, serverId, text]);

    const read = known !== null && known.key === key ? known.read : null;
    const label = read !== null && 'sessionId' in read ? read.agentLabel : undefined;
    const agentId = read !== null && 'sessionId' in read ? read.agentId : undefined;
    return React.useMemo(() => key === null ? null : {
        activate, send,
        ...(label === undefined ? {} : { recipient: { label, ...(agentId === undefined ? {} : { agentId }) } }),
    }, [activate, agentId, key, label, send]);
}
