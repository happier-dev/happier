import { Island } from '../../islands';
import { FEATURES } from '../engines/features-index.js';
import { renderEditorialHtml } from '../editorialRenderer';
import { R11EditorialIsland } from '../editorialHydrate';
import { R11Layout } from './R11Layout';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRec = Record<string, any>;

export type EditorialFeaturePageProps = {
    slug: string;
    data: AnyRec;
};

/**
 * Canonical SSR page component for all 26 R11 bespoke feature pages.
 * Renders complete crawlable HTML at build time and hydrates interactively via
 * the lazy `r11-editorial` island.
 */
export function EditorialFeaturePage({ slug, data }: EditorialFeaturePageProps) {
    const F = (FEATURES as AnyRec)[slug] || data.feature || { sky: 'daybreak' };
    const html = renderEditorialHtml(slug, data);

    return (
        <R11Layout activeSlug={slug} mood={F.sky || 'daybreak'}>
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/diagram.css" />
            <link rel="stylesheet" href={`/r11/styles/features/${slug}.css`} />
            {/* Styles for components shared across pages (public/r11/styles/shared/<name>.css), named by the page data. */}
            {((data.styles as string[] | undefined) ?? []).map((name) => (
                <link key={name} rel="stylesheet" href={`/r11/styles/shared/${name}.css`} />
            ))}
            <div dangerouslySetInnerHTML={{ __html: html }} />
            <Island name="r11-editorial" component={R11EditorialIsland} props={{ slug }} />
        </R11Layout>
    );
}
