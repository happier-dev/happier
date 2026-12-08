/**
 * /tools/schema-generator: one builder per schema.org type the tool offers. Empty fields are dropped rather than
 * emitted as "", because an empty required property is worse for a validator than a missing one.
 */

export const SCHEMA_TYPES = ['SoftwareApplication', 'Organization', 'Article', 'FAQPage', 'BreadcrumbList'] as const;
export type SchemaType = (typeof SCHEMA_TYPES)[number];

export type Fields = Record<string, string>;
/** A repeated row: question/answer for FAQPage, name/url for BreadcrumbList. */
export type Row = { a: string; b: string };
type Node = Record<string, unknown>;

const CONTEXT = 'https://schema.org';

/** `{ key: value }` for every non-empty trimmed value. */
function pick(fields: Fields, keys: readonly string[]): Node {
    const out: Node = {};
    for (const key of keys) {
        const value = fields[key]?.trim();
        if (value) out[key] = value;
    }
    return out;
}

const has = (node: Node) => Object.keys(node).length > 0;
const typed = (type: string, node: Node): Node => ({ '@type': type, ...node });

export function buildJsonLd(type: SchemaType, fields: Fields, rows: Row[] = []): Node {
    const f = (key: string) => fields[key]?.trim() ?? '';
    switch (type) {
        case 'SoftwareApplication': {
            const node: Node = typed(type, pick(fields, ['name', 'description', 'applicationCategory', 'operatingSystem', 'url', 'softwareVersion']));
            const offer = pick(fields, ['price', 'priceCurrency']);
            if (has(offer)) node.offers = typed('Offer', offer);
            const rating = pick(fields, ['ratingValue', 'ratingCount']);
            if (has(rating)) node.aggregateRating = typed('AggregateRating', rating);
            return { '@context': CONTEXT, ...node };
        }
        case 'Organization': {
            const node: Node = typed(type, pick(fields, ['name', 'url', 'logo', 'description', 'email']));
            const sameAs = (fields.sameAs ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
            if (sameAs.length) node.sameAs = sameAs;
            return { '@context': CONTEXT, ...node };
        }
        case 'Article': {
            const node: Node = typed(type, pick(fields, ['headline', 'description', 'image']));
            if (f('authorName')) node.author = typed('Person', { name: f('authorName'), ...(f('authorUrl') ? { url: f('authorUrl') } : {}) });
            if (f('publisherName')) {
                node.publisher = typed('Organization', {
                    name: f('publisherName'),
                    ...(f('publisherLogo') ? { logo: typed('ImageObject', { url: f('publisherLogo') }) } : {}),
                });
            }
            Object.assign(node, pick(fields, ['datePublished', 'dateModified']));
            if (f('url')) node.mainEntityOfPage = typed('WebPage', { '@id': f('url') });
            return { '@context': CONTEXT, ...node };
        }
        case 'FAQPage':
            return {
                '@context': CONTEXT,
                '@type': type,
                mainEntity: complete(rows).map(({ a, b }) => typed('Question', { name: a, acceptedAnswer: typed('Answer', { text: b }) })),
            };
        case 'BreadcrumbList':
            return {
                '@context': CONTEXT,
                '@type': type,
                itemListElement: complete(rows).map(({ a, b }, index) => typed('ListItem', { position: index + 1, name: a, item: b })),
            };
    }
}

function complete(rows: Row[]): Row[] {
    return rows.map(({ a, b }) => ({ a: a.trim(), b: b.trim() })).filter(({ a, b }) => a && b);
}

/** The tag to paste into <head>. `<` is escaped so a value containing `</script>` cannot end the tag; JSON.parse undoes it. */
export function jsonLdScript(node: Node): string {
    const json = JSON.stringify(node, null, 2).replace(/</g, '\\u003c');
    return `<script type="application/ld+json">\n${json}\n</script>`;
}

/**
 * What the current fields still lack for the type to be useful: Google's required properties where it has a rich
 * result (SoftwareApplication, BreadcrumbList), otherwise the one property that names the thing.
 */
export function richResultGaps(type: SchemaType, fields: Fields, rows: Row[]): string[] {
    const missing = (key: string) => !fields[key]?.trim();
    switch (type) {
        case 'SoftwareApplication':
            return [
                ...(missing('name') ? ['name'] : []),
                ...(missing('price') ? ['price'] : []),
                ...(missing('ratingValue') || missing('ratingCount') ? ['a rating (value and count)'] : []),
            ];
        case 'Organization':
            return missing('name') ? ['name'] : [];
        case 'Article':
            return missing('headline') ? ['headline'] : [];
        case 'FAQPage':
            return complete(rows).length === 0 ? ['at least one question with an answer'] : [];
        case 'BreadcrumbList':
            return complete(rows).length < 2 ? ['at least two complete items'] : [];
    }
}
