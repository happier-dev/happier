import * as React from 'react';

import { useArtifactOpener } from '@/components/artifacts/useArtifactOpener';
import { ReturnedResults, type ReturnedResultsItem } from '@/components/results/ReturnedResults';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { RepeatResultLine } from '@/components/workflows/repeat/RepeatResultButton';
import type { AnswerResult } from './answerResults';

/** What one answer made, on one sheet in the reply column (lab agents-at-work, story 2 "One answer, four results"). */
export function AnswerResults({ results, newest = false }: Readonly<{ results: readonly AnswerResult[]; newest?: boolean }>) {
    const { kind, serverId, sessionId, navigate } = useSessionTranscriptSource();
    const home = kind === 'app' ? serverId : null;
    const open = useArtifactOpener({ sessionId, serverId, navigate });
    const items = React.useMemo(() => results.map((reference): ReturnedResultsItem => ({
        key: reference.artifactId, testID: `transcript-result:${reference.artifactId}`, reference,
        // The version this answer gave, also after somebody has changed the entry.
        ...(home && navigate ? { onOpen: () => open({ artifactId: reference.artifactId, bodyVersion: reference.bodyVersion }, reference.title) } : {}),
    })), [home, navigate, open, results]);
    const first = results[0];
    return <ReturnedResults testID="transcript-results" items={items} serverId={home}
        footer={home && newest && first ? <RepeatResultLine artifactId={first.artifactId} bodyVersion={first.bodyVersion} serverId={home} sessionId={sessionId} /> : undefined} />;
}
