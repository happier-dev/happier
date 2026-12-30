import { EXTERNAL_SESSIONS_CANDIDATE_PAGE_MAX_ITEMS } from '@happier-dev/protocol/sessions/external/candidatePageLimit';
import { MAX_EXTERNAL_SESSION_CANDIDATE_TITLE_CODE_UNITS } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { MAX_EXTERNAL_SESSIONS_SOURCE_KIND_CODE_UNITS } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { MAX_PLUGIN_AGENT_EXTERNAL_SESSION_LINK_DATA_BYTES } from '@happier-dev/protocol/plugins/contributions/agentExternalSessions';
import { DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES } from '@happier-dev/plugin-sdk/sessions/external';

export const EXTERNAL_SESSIONS_INVOCATION_POLICY = Object.freeze({
    listCandidates: Object.freeze({ maxItems: EXTERNAL_SESSIONS_CANDIDATE_PAGE_MAX_ITEMS, maxSerializedBytes: 1_048_576 }),
    pageTranscript: Object.freeze({ maxItems: 200, maxSerializedBytes: DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES }),
    readAfterTranscript: Object.freeze({ maxItems: 200, maxSerializedBytes: DEFAULT_EXTERNAL_SESSIONS_PAGE_BYTES }),
    sourceKindMaxCodeUnits: MAX_EXTERNAL_SESSIONS_SOURCE_KIND_CODE_UNITS,
    titleMaxCodeUnits: MAX_EXTERNAL_SESSION_CANDIDATE_TITLE_CODE_UNITS,
    titleShownCodeUnits: 120,
    sourceMaxSerializedBytes: MAX_PLUGIN_AGENT_EXTERNAL_SESSION_LINK_DATA_BYTES,
});
