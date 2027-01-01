import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { serverFetch } from '@/sync/http/client';
import {
    AUTOMATION_V3_RUN_LIST_MAX_ITEMS,
    AutomationV3MissedIssueEvidenceResponseAnswerSchema,
    AutomationV3RunListResponseSchema,
    bindAutomationV3MissedIssueEvidencePath,
    type AutomationV3RunListItem,
} from '@happier-dev/protocol/automations/automationApiV3';

import { getAutomationAuthHeaders, readAutomationApiJson } from './apiAutomationHttp';
import type { AutomationRequestContext } from './apiAutomations';

/** Current bounded Run summaries for every Automation trigger kind. */
export async function listAutomationDefinitionRuns(params: Readonly<{
    credentials?: AuthCredentials;
    limit?: number;
    cursor?: string | null;
    signal?: AbortSignal;
    requestContext?: AutomationRequestContext;
    automationId?: string;
    attention?: 'required';
}>): Promise<{ runs: AutomationV3RunListItem[]; nextCursor: string | null }> {
    const limit = typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.min(Math.max(Math.floor(params.limit), 1), AUTOMATION_V3_RUN_LIST_MAX_ITEMS)
        : 20;
    const cursorParam = params.cursor ? `&cursor=${encodeURIComponent(params.cursor)}` : '';
    const attentionParam = params.attention ? '&attention=required' : '';
    const path = params.automationId === undefined
        ? '/v3/automations/runs'
        : `/v3/automations/${encodeURIComponent(params.automationId)}/runs`;
    const raw = await readAutomationApiJson(
        `${path}?limit=${limit}${cursorParam}${attentionParam}`,
        {
            ...(params.credentials ? { headers: getAutomationAuthHeaders(params.credentials) } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
        },
        { includeAuth: params.credentials === undefined }, params.requestContext, params.requestContext?.request ?? serverFetch, params.credentials,
    );
    return AutomationV3RunListResponseSchema.parse(raw);
}

/** A single selected History row, outside the content-free Run list. */
export async function readAutomationMissedIssueEvidenceEnvelope(params: Readonly<{
    credentials: AuthCredentials;
    automationId: string;
    dispositionId: string;
    signal: AbortSignal;
    requestContext: AutomationRequestContext;
}>) {
    const raw = await readAutomationApiJson(
        bindAutomationV3MissedIssueEvidencePath(params.automationId, params.dispositionId),
        { headers: getAutomationAuthHeaders(params.credentials), signal: params.signal },
        { includeAuth: false }, params.requestContext, params.requestContext.request, params.credentials,
    );
    return AutomationV3MissedIssueEvidenceResponseAnswerSchema.parse(raw).envelope;
}
