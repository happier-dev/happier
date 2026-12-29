import {
    DATAFORSEO_GOOGLE_OVERVIEW_ARTIFACT_KIND, dataForSeoDomain,
    type dataForSeoGoogleOverviewsInput, type dataForSeoGoogleOverviewsResult,
} from '@happier-dev/seo-protocol/v1';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { isObjectRecord } from '@happier-dev/plugin-sdk/validation';
import { createDataForSeoClient, locale } from './reads.js';
import { documentTime, documentMarket, measureQueries, notMeasured, researchMarkdown, saveResearchArtifact } from './research.js';

function invalidResponse(): never {
    throw new PluginError({ code: 'invalid_provider_response' });
}

function readOverview(query: string, domain: string, results: unknown[]) {
    const [page] = results;
    if (!isObjectRecord(page)) invalidResponse();
    if (page.items === null && page.items_count === 0) return { query, status: 'not_shown' as const };
    if (!Array.isArray(page.items)) invalidResponse();

    const citedPages = new Set<string>();
    function addReferences(value: unknown) {
        if (value !== null && !Array.isArray(value)) invalidResponse();
        for (const reference of value ?? []) {
            if (!isObjectRecord(reference) || typeof reference.url !== 'string') invalidResponse();
            const citedDomain = dataForSeoDomain(reference.url);
            if (citedDomain === domain || citedDomain?.endsWith('.' + domain)) citedPages.add(reference.url);
        }
    }

    let shown = false;
    for (const item of page.items) {
        if (!isObjectRecord(item) || typeof item.type !== 'string') invalidResponse();
        if (item.type !== 'ai_overview') continue;
        shown = true;
        if (item.items !== null && !Array.isArray(item.items)) invalidResponse();
        if (item.asynchronous_ai_overview === true && !item.items?.length &&
            !(Array.isArray(item.references) && item.references.length)) {
            invalidResponse();
        }
        addReferences(item.references);
        for (const element of item.items ?? []) {
            if (!isObjectRecord(element) || typeof element.type !== 'string') invalidResponse();
            if (element.type === 'ai_overview_element') addReferences(element.references);
        }
    }
    return shown ? { query, status: 'shown' as const, citedPages: [...citedPages] }
        : { query, status: 'not_shown' as const };
}

export async function measureGoogleOverviews(
    input: ReturnType<typeof dataForSeoGoogleOverviewsInput.parse>,
    context: PluginAccountActionContext,
): Promise<ReturnType<typeof dataForSeoGoogleOverviewsResult.parse>> {
    const domain = dataForSeoDomain(input.domain);
    if (!domain) throw new PluginError({ code: 'invalid_domain' });
    const request = createDataForSeoClient(context, { expectedAccount: input.credentialRef });
    const market = locale(input);
    const observations = await measureQueries(input.queries, async query => {
        const results = await request('/serp/google/organic/live/advanced', {
            keyword: query.replaceAll('%', '%25').replaceAll('+', '%2B'),
            ...market,
            depth: 10,
            load_async_ai_overview: true,
        });
        return readOverview(query, domain, results);
    }, context.signal);
    const summary = {
        provider: 'dataforseo' as const, surface: 'google_ai_overview' as const, domain,
        locationCode: input.locationCode, languageCode: input.languageCode, observedAtMs: context.invokedAtMs,
        cited: observations.filter(row => row.status === 'shown' && row.citedPages.length > 0).length,
        successful: observations.filter(row => row.status !== 'failed').length,
        total: observations.length,
    };
    const title = `Google AI Overviews · ${domain}`;
    const failed = summary.total - summary.successful;
    const counts = [
        summary.successful ? `Cited for ${summary.cited} of ${summary.successful} measured ${summary.successful === 1 ? 'query' : 'queries'}.` : 'No query could be measured.',
        ...(summary.successful && failed ? [`${failed} ${failed === 1 ? 'query' : 'queries'} could not be measured.`] : []),
    ].join(' ');
    const body = `# ${researchMarkdown(title)}

Measured ${documentTime(summary.observedAtMs)} with DataForSEO on Google · ${documentMarket(summary.locationCode, summary.languageCode)}

${counts}

${observations.map(row => {
        const result = row.status === 'failed' ? notMeasured(row.code)
            : row.status === 'not_shown' ? 'no overview shown'
            : row.citedPages.length ? `cited: ${row.citedPages.map(url => `[${researchMarkdown(url)}](<${url}>)`).join(', ')}` : 'overview shown, site not cited';
        return `- ${researchMarkdown(row.query)}: ${result}`;
    }).join('\n')}
`;
    const header = { kind: DATAFORSEO_GOOGLE_OVERVIEW_ARTIFACT_KIND, title, aiOverview: summary };
    const saved = await saveResearchArtifact(header, body, context);
    return { ...summary, observations, saved };
}
