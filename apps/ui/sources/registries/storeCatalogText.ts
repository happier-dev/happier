import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { bundledContentEn } from '@/text/translations/bundledContent/en';
import type { useRegistryItems } from './useRegistryItems';

type CurationPage = ReturnType<typeof useRegistryItems>['curation'][number];

const keyPart = (id: string) => id.replace(/-(.)/g, (_match, next: string) => next.toUpperCase());

/** The App's translation of a curated sentence, or the sentence itself once the catalogue says something else. */
const read = (key: string, text: string) =>
    resolvePluginLocalizedText({ projection: null, pluginId: '', value: { key: `storeCatalog.${key}`, fallback: text } });

const withDescription = (key: string, value: Readonly<{ description?: string }>) =>
    value.description === undefined ? {} : { description: read(`${key}.description`, value.description) };

/**
 * The curated catalogue arrives in English. Every Store shelf reads it through one curation, so its editorial
 * sentences are translated here once; names of apps and services stay as published.
 */
export function localizeStoreCuration(pages: readonly CurationPage[]): readonly CurationPage[] {
    return pages.map(page => {
        const { discovery } = page;
        return { ...page, discovery: { ...discovery,
            ...(discovery.featured ? { featured: { ...discovery.featured,
                reason: read(`items.${keyPart(discovery.featured.item)}.reason`, discovery.featured.reason) } } : {}),
            items: discovery.items.map(item => ({ ...item, ...withDescription(`items.${keyPart(item.id)}`, item) })),
            categories: discovery.categories.map(category => {
                if (category.deferred) return category;
                const key = `categories.${keyPart(category.id)}`;
                return { ...category, title: read(`${key}.title`, category.title), ...withDescription(key, category) };
            }),
            jobs: discovery.jobs.map(job => {
                const key = `jobs.${keyPart(job.id)}`;
                const known: Readonly<Record<string, Readonly<{ title: string }>>> =
                    (bundledContentEn.storeCatalog.jobs as Readonly<Record<string, { groups: Record<string, { title: string }> }>>)[keyPart(job.id)]?.groups ?? {};
                return { ...job, title: read(`${key}.title`, job.title), ...withDescription(key, job),
                    groups: job.groups.map(group => {
                        // A group has no id of its own; its English title finds the translated one.
                        const id = Object.keys(known).find(candidate => known[candidate]!.title === group.title);
                        const groupKey = `${key}.groups.${id}`;
                        return id ? { ...group, title: read(`${groupKey}.title`, group.title), ...withDescription(groupKey, group) } : group;
                    }) };
            }),
        } };
    });
}
