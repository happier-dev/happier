import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import type { PluginServices } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, AutomationV3RunDetailSchema,
    type AutomationCloudGrowthTarget,
} from '@happier-dev/protocol/automations/automationApiV3';
import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { isTerminalAutomationRunStateV3 } from '@happier-dev/protocol/automations/automationRunStateV3';
import { sealAutomationStoredActionDefinitionTemplateV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import {
    growthSeoCrawlAdmissionSchema, growthSeoCrawlResponseSchema, growthSiteRowsPageSchema,
    type GrowthSeoCrawlResponse,
} from '@happier-dev/protocol/growth/growthPlacementV1';

import { AUTOMATION_HTTP_TIMEOUT_MS, createAutomationDefinition, getAutomationDefinition, reconcileAutomationDefinition } from '@/api/automations';
import axios from '@/api/client/credentialAxios';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getRandomBytes } from '@/api/encryption';
import { resolveOfflineReconnectionBackoffDelayMs } from '@/api/offline/serverConnectionErrors';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createCliAutomationEncryptionResolver } from '@/session/actions/workflowTriggers';
import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';
import type { GrowthPlacementAccount } from './growthPlacement';

const updateReader = answerReader(UpdateContainerSchema);

async function waitForCrawlRun(
    token: string,
    serverUrl: string,
    runId: string,
    signal: AbortSignal,
    read: () => Promise<ReturnType<typeof AutomationV3RunDetailSchema.parse>>,
) {
    signal.throwIfAborted();
    let dispose: (() => Promise<void>) | undefined;
    let removeAbortListener: (() => void) | undefined;
    try {
        return await new Promise<Awaited<ReturnType<typeof read>>>((resolve, reject) => {
            let reading = false;
            let requested = false;
            let finished = false;
            const fail = (error: unknown) => {
                finished = true;
                reject(error);
            };
            const refresh = async () => {
                requested = true;
                if (reading || finished) return;
                reading = true;
                try {
                    while (requested && !finished) {
                        requested = false;
                        const run = await read();
                        if (isTerminalAutomationRunStateV3(run.state)) {
                            finished = true;
                            resolve(run);
                        }
                    }
                } catch (error) {
                    fail(error);
                } finally {
                    reading = false;
                }
            };
            const onAbort = () => fail(signal.reason);
            signal.addEventListener('abort', onAbort, { once: true });
            removeAbortListener = () => signal.removeEventListener('abort', onAbort);
            ({ dispose } = observeSessionSocketEvents({ token, serverUrl, scope: 'user' }, {
                onConnected: () => void refresh(),
                onError: fail,
                onUpdate(value) {
                    const update = updateReader.safeParse(value);
                    if (!update.success) return;
                    const body = update.data.body;
                    if (body.t === 'automation-run-updated' && body.runId === runId && isTerminalAutomationRunStateV3(body.state)) {
                        void refresh();
                    }
                },
            }));
        });
    } finally {
        removeAbortListener?.();
        await dispose?.().catch(() => undefined);
    }
}

export async function runGrowthSeoCrawl(
    requester: GrowthPlacementAccount,
    siteId: string,
    input: Parameters<NonNullable<NonNullable<PluginServices['growthPlacement']>['runSeoCrawl']>>[1],
    idempotencyKey: string,
    signal: AbortSignal,
): Promise<GrowthSeoCrawlResponse> {
    const { credentials, serverHttpBaseUrl } = requester;
    const token = credentials.token;
    const accountId = readAccountIdFromToken(token);
    const unavailable = () => new PluginError({ code: 'seo_cloud_crawl_unavailable' });
    if (!accountId) throw unavailable();
    signal.throwIfAborted();
    if (!await requester.isCurrent(signal)) throw unavailable();

    const digest = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    const automationId = `seo-crawl-${digest([accountId, siteId])}`;
    const request = { headers: { authorization: `Bearer ${token}` }, signal,
        timeout: AUTOMATION_HTTP_TIMEOUT_MS, maxRedirects: 0, validateStatus: () => true };
    const admissionRequest = { ...request, headers: { ...request.headers, 'idempotency-key': digest([idempotencyKey]) } };
    const cloudGrowth: Extract<AutomationCloudGrowthTarget, { jobKind: 'seo_crawl' }> = {
        siteId, jobKind: 'seo_crawl', baseUrl: input.baseUrl, maxPages: input.maxPages,
        noSitemapPageLimit: input.noSitemapPageLimit,
    };
    const onHome = async <T>(run: () => Promise<T>): Promise<T> => {
        signal.throwIfAborted();
        return runWithServerHttpBaseUrl(serverHttpBaseUrl, run);
    };
    const reconnect = async <T>(run: () => Promise<T>): Promise<T> => {
        for (let failure = 0; ; failure++) {
            try {
                return await onHome(run);
            } catch (error) {
                signal.throwIfAborted();
                if (!classifyServerEndpointError(error).retryable) throw error;
                await delay(resolveOfflineReconnectionBackoffDelayMs(failure), undefined, { signal });
            }
        }
    };
    const readDefinition = () => onHome(() => getAutomationDefinition({ token, automationId, signal }));
    try {
        if (!await readDefinition()) {
            const resolveEncryption = createCliAutomationEncryptionResolver({ credentials, serverHttpBaseUrl, signal });
            const encryption = await resolveEncryption();
            const template = sealAutomationStoredActionDefinitionTemplateV1({
                template: { v: 1, prompt: '', actionInput: { kind: 'literal', value: { siteId } },
                    display: deriveAutomationDefinitionDisplayV1({ title: `Crawl · ${input.displayName}` }) },
                encryption, randomBytes: getRandomBytes,
            });
            try {
                await onHome(() => createAutomationDefinition({ token, signal, input: {
                    automationId, name: AUTOMATION_PRIVATE_DISPLAY_PLACEHOLDER_V1, description: null,
                    enabled: true, assignments: [], triggers: [], cloudGrowth,
                    executionRecipe: { v: 1, templateVersion: 1, template, triggerEvidence: null,
                        target: { kind: 'contributedAction', action: { pluginId: 'happier.seo', localId: 'crawls/run' } } },
                } }));
            } catch (error) {
                // A concurrent first invocation may have created the same Account/site Automation.
                if (!await readDefinition()) throw error;
            }
        }

        const sitePath = `${serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}`;
        const admit = () => reconnect(async () => {
            const response = await axios.post(`${sitePath}/seo-crawl`, { automationId,
                baseUrl: cloudGrowth.baseUrl, maxPages: cloudGrowth.maxPages, noSitemapPageLimit: cloudGrowth.noSitemapPageLimit }, admissionRequest);
            if (response.status >= 500) throw createHttpStatusError(response.status, 'Cloud SEO admission unavailable');
            return response;
        });
        let receipt = await admit();
        if (receipt.status === 409 && receipt.data?.error === 'seo_crawl_definition_changed') {
            const existing = await readDefinition();
            if (!existing) throw unavailable();
            await onHome(() => reconcileAutomationDefinition({ token, automationId, signal, input: {
                expectedTemplateVersion: existing.templateVersion, name: existing.name, description: existing.description,
                enabled: existing.enabled, assignments: [], cloudGrowth,
                triggers: existing.triggers.map(trigger => ({
                    kind: 'existing', triggerId: trigger.id, expectedRevision: trigger.revision,
                })), removedTriggers: [],
            } }));
            receipt = await admit();
        }
        if (receipt.status !== 202) {
            const refusal = growthSeoCrawlResponseSchema.safeParse(receipt.data);
            if (refusal.success && !refusal.data.ok) return refusal.data;
            throw unavailable();
        }
        const { runId, automationId: admittedAutomationId } = growthSeoCrawlAdmissionSchema.parse(receipt.data);
        if (admittedAutomationId !== automationId) throw unavailable();
        const runPath = `${serverHttpBaseUrl}/v3/automations/${encodeURIComponent(automationId)}/runs/${encodeURIComponent(runId)}`;
        const run = await waitForCrawlRun(token, serverHttpBaseUrl, runId, signal, () => reconnect(async () => {
            const response = await axios.get(runPath, request);
            if (response.status >= 500) throw createHttpStatusError(response.status, 'Cloud SEO Run unavailable');
            if (response.status !== 200) throw unavailable();
            return AutomationV3RunDetailSchema.parse(response.data);
        }));
        const rows = await reconnect(async () => {
            const query = new URLSearchParams({ kind: 'crawl', take: '1', idPrefix: runId });
            const response = await axios.get(`${sitePath}/rows?${query}`, request);
            if (response.status >= 500) throw createHttpStatusError(response.status, 'Cloud SEO history unavailable');
            if (response.status === 409) return [];
            if (response.status !== 200) throw unavailable();
            return growthSiteRowsPageSchema.parse(response.data).rows;
        });
        const row = rows.find(item => item.kind === 'crawl' && item.id === runId);
        if (!row || row.kind !== 'crawl') return { ok: false, error: run.errorCode ?? 'seo_cloud_crawl_unavailable' };
        const summary = row.value.summary;
        return growthSeoCrawlResponseSchema.parse({
            ok: true, crawlId: runId, state: run.state === 'succeeded' ? 'succeeded' : 'failed',
            pagesTotal: summary && typeof summary === 'object' && !Array.isArray(summary) ? summary.pagesTotal : undefined,
            failureCode: run.errorCode,
        });
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PluginError) throw error;
        throw unavailable();
    }
}
