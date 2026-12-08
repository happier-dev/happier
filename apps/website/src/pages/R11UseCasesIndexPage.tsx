import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { USE_CASES, USE_CASE_GROUPS } from '../r11/useCases';
import { extrasListHTML } from '../r11/editorialRenderer';
import { escapeHtml } from '../r11/engines/publicWalls';
import { STYLE } from '../r11/pages/html/features';

/**
 * /use-cases: every story, grouped as USE_CASE_GROUPS orders them (useCases.ts, the same records the Use cases menu and each
 * use-case page read), each group drawn by the /features hub's shared feature list (editorialRenderer `extrasListHTML`) so
 * both indexes look and behave alike. Each group's section id is its anchor (`/use-cases#teams`).
 */
export function R11UseCasesIndexPage() {
  const bySlug = new Map(USE_CASES.map((uc) => [uc.slug, uc]));
  return (
    <R11Layout activeSlug="use-cases" mood="daybreak">
      <link rel="stylesheet" href="/r11/styles/editorial.css" />
      {STYLE ? <style dangerouslySetInnerHTML={{ __html: STYLE }} /> : null}
      <div className="ed" id="main">
        <header
          className="ed-hero ed-hero--center"
          style={{ paddingBottom: 24 }}
        >
          <div className="wrap">
            <div
              className="ed-hero__words ed-hero__words--center"
              data-quiet=""
            >
              <h1>Concrete jobs, from first prompt to production.</h1>
              <p className="ed-hero__lede">
                Follow {USE_CASES.length} real workflows across coding,
                orchestration, voice, design, teams, and servers, on your own machines or with Happier Cloud.
              </p>
              <div className="ed-acts">
                <a className="btn btn--solid" href="/features">
                  Browse all features
                </a>
                <a className="ed-quiet" href="/download">
                  Get Happier <span className="arrow" aria-hidden="true">→</span>
                </a>
              </div>
            </div>
          </div>
        </header>

        {USE_CASE_GROUPS.map((group, i) => (
          <section
            key={group.id}
            id={group.id}
            className="ed-sec"
            style={{ paddingTop: i === 0 ? 48 : 72, paddingBottom: i === USE_CASE_GROUPS.length - 1 ? 96 : undefined }}
            aria-labelledby={`ucg-${group.id}`}
          >
            <div className="wrap">
              <div className="ed-head" data-quiet="">
                <h2 id={`ucg-${group.id}`}>{group.label}</h2>
                <p className="ed-lede">{group.say}</p>
              </div>
              <div
                dangerouslySetInnerHTML={{
                  __html: extrasListHTML(
                    group.slugs.flatMap((slug) => {
                      const uc = bySlug.get(slug);
                      return uc
                        ? [{ icon: uc.icon, title: escapeHtml(uc.title.replace(/\.$/, '')), text: escapeHtml(uc.hint), href: `/use-cases/${uc.slug}` }]
                        : [];
                    }),
                  ),
                }}
              />
            </div>
          </section>
        ))}
      </div>
      <Island
        name="r11-page-boot"
        component={R11PageBootIsland}
        props={{ page: 'features' }}
      />
    </R11Layout>
  );
}
