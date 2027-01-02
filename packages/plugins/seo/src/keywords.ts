import { seoFindingFor } from './checks.js';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import type { Finding } from './checks.js';
import type { Page } from './crawler.js';
import { KEYWORD_ADDITION_TERM_PREFIX, keywordAdditionTermPrefix } from './keywordAdditionIdentity.js';
import { httpUrl, integer, readSite, saveSiteKeywordAttachment, text, type Site } from './sites.js';

const closed = { policy: 'closed' } as const;
const source = defineProtocolUnion([defineProtocolLiteral('manual'), defineProtocolLiteral('gsc'), defineProtocolLiteral('bing'),
    defineProtocolLiteral('dataforseo'), defineProtocolLiteral('agent')]);
const term = defineProtocolObject({
    id: text, keyword: text, cluster: text.optional(), priority: integer, notes: text.optional(), source,
}, closed);
const fields = { name: text, terms: defineProtocolArray(term) };
export const keywordLists = defineAccountCollection({
    id: 'keyword-lists', schemaVersion: 1, rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    schema: defineProtocolObject({ id: text, ...fields }, closed),
});
const mapping = defineProtocolObject({ termId: text, targetUrl: text }, closed);
export const listKeywordsInput = defineProtocolObject({ siteId: text.optional(), cursor: text.optional(),
    includeTracking: defineProtocolLiteral(true).optional() }, closed);
const keywordOperation = defineProtocolObject({
    kind: defineProtocolUnion([defineProtocolLiteral('append'), defineProtocolLiteral('undo')]),
    id: defineProtocolString({ pattern: '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$' }),
}, closed);
export const saveKeywordsInput = defineProtocolObject({
    name: text.optional(), terms: fields.terms.optional(), listId: text.optional(), siteId: text.optional(),
    targets: defineProtocolArray(mapping).optional(), operation: keywordOperation.optional(),
}, closed);
export const removeKeywordsInput = defineProtocolObject({ listId: text }, closed);

type KeywordReadContext = PluginInvocationContext | PluginAccountActionContext;
type KeywordListValue = ReturnType<typeof keywordLists.schema.parse>;

function collection(context: KeywordReadContext) {
    return requireAccountStorage(context, { code: 'seo_account_storage_unavailable', message: 'Account storage is unavailable.' }).collection(keywordLists);
}

export async function listKeywords(input: ReturnType<typeof listKeywordsInput.parse>, context: KeywordReadContext) {
    if (!input.siteId) {
        const store = collection(context);
        const { signal } = context;
        const { rows, nextCursor } = await store.query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor: input.cursor }, { signal });
        return { items: rows.map(row => row.value), nextCursor: nextCursor ?? null };
    }
    const { value: site } = await readSite(input.siteId, context);
    return { items: await readAttachedKeywordLists(site, context), nextCursor: null };
}

export async function readKeywordListsByIds(listIds: readonly string[], context: KeywordReadContext): Promise<KeywordListValue[]> {
    if (!listIds.length) return [];
    const store = collection(context);
    const rows = await Promise.all(listIds.map(id => store.get(id, { signal: context.signal })));
    return rows.flatMap(row => row ? [row.value] : []);
}

export async function readAttachedKeywordLists(site: Site, context: KeywordReadContext) {
    const attachments = new Map((site.keywordAttachments ?? []).map(attachment => [attachment.listId, attachment]));
    const lists = await readKeywordListsByIds([...attachments.keys()], context);
    return lists.map(list => {
        const targets = new Map(attachments.get(list.id)?.targets.map(target => [target.termId, target.targetUrl]));
        return { ...list, terms: list.terms.map(item => ({ ...item, targetUrl: targets.get(item.id) ?? null })) };
    });
}

export async function saveKeywords(
    input: ReturnType<typeof saveKeywordsInput.parse>,
    context: KeywordReadContext,
): Promise<{ list: KeywordListValue } | { list: KeywordListValue; insertedTermIds: string[] }> {
    const store = collection(context);
    const { signal } = context;
    const before = input.listId ? await store.get(input.listId, { signal }) : null;
    if (input.listId && !before) throw new PluginError({ code: 'seo_keyword_list_not_found' });
    const termIds = new Set(input.terms?.map(item => item.id));
    if (input.terms && termIds.size !== input.terms.length) throw new PluginError({ code: 'seo_duplicate_keyword_term' });
    if (input.operation) {
        if (!before || input.name !== undefined || input.siteId !== undefined || input.targets !== undefined) {
            throw new PluginError({ code: 'seo_keyword_operation_invalid' });
        }
        const prefix = keywordAdditionTermPrefix(input.operation.id);
        const current = before.value.terms;
        if (input.operation.kind === 'undo') {
            if (input.terms !== undefined) throw new PluginError({ code: 'seo_keyword_operation_invalid' });
            const terms = current.filter(item => !item.id.startsWith(prefix));
            if (terms.length === current.length) return { list: before.value };
            const row = await store.put({ ...before.value, terms }, { expectedRevision: before.revision, signal });
            return { list: row.value };
        }
        if (!input.terms) throw new PluginError({ code: 'seo_keyword_operation_invalid' });
        const existingIds = new Set(current.map(item => item.id));
        const inserted = input.terms
            .filter(item => !existingIds.has(item.id) && !existingIds.has(prefix + item.id))
            .map(item => ({ ...item, id: prefix + item.id }));
        const insertedTermIds = inserted.map(item => item.id);
        if (!inserted.length) return { list: before.value, insertedTermIds };
        const row = await store.put({ ...before.value, terms: [...current, ...inserted] },
            { expectedRevision: before.revision, signal });
        return { list: row.value, insertedTermIds };
    }
    // A Site attachment to an existing list owns only target mappings. Some callers include an older copy of the list.
    const attachedList = input.siteId ? before?.value : undefined;
    const name = attachedList?.name ?? input.name;
    const terms = attachedList?.terms ?? input.terms;
    if (!name || !terms) throw new PluginError({ code: 'seo_keyword_save_fields_required' });
    const targetTermIds = attachedList ? new Set(terms.map(item => item.id)) : termIds;
    if (input.targets && !input.siteId) throw new PluginError({ code: 'seo_keyword_site_required' });
    const site = input.siteId ? (await readSite(input.siteId, context)).value : undefined;
    const seen = new Set<string>();
    const targets = site && input.targets?.map(({ termId, targetUrl }) => {
        const url = httpUrl(targetUrl, site.baseUrl);
        if (!targetTermIds.has(termId) || seen.has(termId) || !url || url.origin !== new URL(site.baseUrl).origin) {
            throw new PluginError({ code: 'seo_invalid_keyword_target' });
        }
        seen.add(termId);
        return { termId, targetUrl: url.href };
    });
    if (site && attachedList) {
        await saveSiteKeywordAttachment(site.id, attachedList.id, targets, context);
        return { list: attachedList };
    }
    const id = before?.rowId ?? globalThis.crypto.randomUUID();
    if (terms.some(item => item.id.startsWith(KEYWORD_ADDITION_TERM_PREFIX))) {
        const existingIds = new Set(before?.value.terms.map(item => item.id));
        if (terms.some(item => item.id.startsWith(KEYWORD_ADDITION_TERM_PREFIX) && !existingIds.has(item.id))) {
            throw new PluginError({ code: 'seo_keyword_operation_invalid' });
        }
    }
    const row = await store.put({ id, name, terms },
        { expectedRevision: before?.revision ?? 'absent', signal });
    if (site) await saveSiteKeywordAttachment(site.id, id, targets, context);
    return { list: row.value };
}

export async function removeKeywords({ listId }: ReturnType<typeof removeKeywordsInput.parse>, context: PluginInvocationContext) {
    const store = collection(context);
    const { signal } = context;
    const row = await store.get(listId, { signal });
    if (row) await store.delete(listId, { expectedRevision: row.revision, signal });
    return { removed: Boolean(row) };
}

export const normalizePhrase = (phrase: string) => phrase.trim().replace(/\s+/gu, ' ')
    .replace(/[\u2018\u2019]/gu, "'").replace(/[\u201C\u201D]/gu, '"').toLowerCase();
const TARGET_KEYWORD_UNOBSERVED = 'target_keyword_unobserved';
const TARGET_KEYWORD_MISSING = 'target_keyword_missing';
const GSC_KEYWORD_CANNIBALIZATION = 'gsc_keyword_cannibalization';

export function isKeywordAuditFinding(code: string): boolean {
    return code === TARGET_KEYWORD_UNOBSERVED || code === TARGET_KEYWORD_MISSING || code === GSC_KEYWORD_CANNIBALIZATION;
}

export async function auditKeywordTargets(site: Site, pages: readonly Page[], context: KeywordReadContext) {
    if (!site.keywordAttachments?.length) return [];
    const lists = await readAttachedKeywordLists(site, context);
    const byUrl = new Map(pages.map(page => [page.url, page]));
    const targets = new Map<string, { keyword: string; priority: number }>();
    for (const list of lists) for (const term of list.terms) {
        if (term.targetUrl === null) continue;
        const previous = targets.get(term.targetUrl);
        if (!previous || term.priority > previous.priority || term.priority === previous.priority && term.keyword < previous.keyword) {
            targets.set(term.targetUrl, term);
        }
    }
    const findings: Finding[] = [];
    for (const [url, { keyword }] of targets) {
        const page = byUrl.get(url);
        if (!page?.analysis) {
            findings.push({ kind: 'review', severity: 'Info', code: TARGET_KEYWORD_UNOBSERVED,
                message: 'The pinned target has no observed HTML in this crawl.', urls: [url] });
            continue;
        }
        const phrase = normalizePhrase(keyword);
        const missing = (['title', 'h1', 'metaDescription'] as const).filter(field => !normalizePhrase(page[field] ?? '').includes(phrase));
        if (missing.length) findings.push({ kind: 'review', severity: 'Warning', code: TARGET_KEYWORD_MISSING,
            message: 'The target keyword is missing from: ' + missing.join(', '), urls: [url] });
    }
    return findings;
}

export function keywordCannibalizationEvidence(rows: readonly { keyword: string; url: string; impressions: number }[], tracked: ReadonlySet<string>) {
    const queries = new Map<string, Map<string, number>>();
    for (const { keyword, url, impressions } of rows) {
        if (impressions <= 0) continue;
        const key = normalizePhrase(keyword);
        const group = queries.get(key) ?? new Map<string, number>();
        group.set(url, Math.max(group.get(url) ?? 0, impressions));
        queries.set(key, group);
    }
    return [...queries].flatMap(([keyword, group]) => {
        const sum = [...group.values()].reduce((total, impressions) => total + impressions, 0);
        const urls = [...group].filter(([, impressions]) => tracked.has(keyword) || impressions * 10 >= sum)
            .sort(([a, seen], [b, other]) => other - seen || (a < b ? -1 : 1)).map(([url]) => url);
        if (urls.length < 2 || !tracked.has(keyword) && [...group.values()].some(impressions => impressions * 5 > sum * 4)) return [];
        return [{ keyword, urls }];
    });
}

export function keywordCannibalization(rows: Parameters<typeof keywordCannibalizationEvidence>[0], tracked: ReadonlySet<string>) {
    return keywordCannibalizationEvidence(rows, tracked).map(({ keyword, urls }) =>
        seoFindingFor(GSC_KEYWORD_CANNIBALIZATION,
            'Multiple pages share search impressions for "' + keyword.slice(0, 200) + '".', urls));
}

export async function trackedKeywords(siteId: string, context: KeywordReadContext) {
    const { items } = await listKeywords({ siteId }, context);
    return new Set(items.flatMap(list => list.terms.map(item => normalizePhrase(item.keyword))));
}
