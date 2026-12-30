import * as React from 'react';

import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { WhatCameBack, type WhatCameBackItem } from '@/components/results/WhatCameBack';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import type { AnswerResult } from './answerResults';

/** What one answer made, on one sheet in the reply column (lab agents-at-work, story 2 "One answer, four results"). */
export function AnswerResults({ results }: Readonly<{ results: readonly AnswerResult[] }>) {
    const { kind, serverId, navigate } = useSessionTranscriptSource();
    const home = kind === 'app' ? serverId : null;
    const items = React.useMemo(() => results.map((reference): WhatCameBackItem => ({
        key: reference.artifactId, testID: `transcript-result:${reference.artifactId}`, reference,
        // The version this answer gave, also after somebody has changed the entry.
        ...(home && navigate ? { onOpen: () => {
            navigate(artifactViewRoute(reference.artifactId, { serverId: home, bodyVersion: reference.bodyVersion }));
            return true;
        } } : {}),
    })), [home, navigate, results]);
    return <WhatCameBack testID="transcript-results" items={items} serverId={home} />;
}
