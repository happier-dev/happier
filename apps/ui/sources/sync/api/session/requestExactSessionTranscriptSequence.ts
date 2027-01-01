import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
    buildSessionMessagesPath,
    SessionMessagesPageV1Schema,
    SessionMessageSelectionAbsentV1Schema,
    type SessionMessagesPageV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

const sessionMessagesPageAnswer = answerReader(SessionMessagesPageV1Schema);

export async function requestExactSessionTranscriptSequence(params: Readonly<{
    sessionId: string;
    messageSeq: number;
    includeToolOutput?: true;
    request: (path: string) => Promise<Response>;
}>): Promise<
    | { status: 'found'; path: string; page: SessionMessagesPageV1 }
    | { status: 'missing' }
    | { status: 'unsupported' }
> {
    const { sessionId, messageSeq, includeToolOutput } = params;
    const path = buildSessionMessagesPath({ sessionId, scope: 'all', messageSeq, includeToolOutput });
    const response = await params.request(path);
    if (!response.ok) {
        if (response.status === 404 && SessionMessageSelectionAbsentV1Schema.safeParse(await response.json().catch(() => null)).success) {
            return { status: 'missing' };
        }
        throw new Error(`Could not read transcript selection (HTTP ${response.status})`);
    }
    const page = sessionMessagesPageAnswer.parse(await response.json());
    return page.selectedMessageSeq === messageSeq ? { status: 'found', path, page } : { status: 'unsupported' };
}
