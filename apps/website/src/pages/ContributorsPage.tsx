import { ContributorWall } from '../components/ContributorWall';
import { PageHeader, PageShell } from '../components/PageShell';
import { useSiteData } from '../i18n/siteData';
import { Island } from '../islands';

/**
 * /contributors: the people whose code is in Happier.
 *
 * The intro and the Contributor pass note are prerendered prose; the grid is one
 * island reading contributors.json, with a link to GitHub's own list until it loads.
 */
export function ContributorsPage() {
    const {
        plans: { CONTRIBUTORS_PAGE, SUPPORTERS_PAGE },
    } = useSiteData();

    return (
        <PageShell>
            <PageHeader eyebrow={CONTRIBUTORS_PAGE.eyebrow} title={CONTRIBUTORS_PAGE.title} standfirst={CONTRIBUTORS_PAGE.intro}>
                <p className="mt-4 max-w-[720px] text-[16px] leading-[1.65] [text-wrap:pretty]" style={{ color: 'var(--muted)' }}>
                    {CONTRIBUTORS_PAGE.claim}
                </p>
                <div className="mt-[26px] flex flex-wrap gap-2.5">
                    <a href={CONTRIBUTORS_PAGE.repoUrl} target="_blank" rel="noopener" className="plan-pill plan-pill--pri">
                        {CONTRIBUTORS_PAGE.repoCta}
                    </a>
                    <a href="/supporters" hrefLang="en" className="plan-pill">
                        {SUPPORTERS_PAGE.eyebrow}
                    </a>
                </div>
            </PageHeader>

            <section data-section="contributors-wall" className="relative">
                <div className="mx-auto max-w-[1400px] px-6 pb-24 pt-10 md:px-10 md:pb-32 md:pt-14">
                    <div className="max-w-[1100px]">
                        <Island name="contributor-wall" component={ContributorWall} />
                    </div>
                </div>
            </section>
        </PageShell>
    );
}
