import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { R11PageClose } from '../r11/components/R11PageClose';
import { USE_CASES, USE_CASE_GROUPS, type UseCaseRecord } from '../r11/useCases';
import { extrasListHTML } from '../r11/editorialRenderer';
import { escapeHtml } from '../r11/engines/publicWalls';
import { STYLE } from '../r11/pages/html/features';
import { picOf } from './R11UseCasePage';

/** A story's picture: its `thumb`, else its hero, framed on the part a phone shows (`mcrop`) when the capture has one. */
const thumbShot = (uc: UseCaseRecord) => uc.thumb ?? uc.heroShot;
const thumbOf = (uc: UseCaseRecord) => {
    const s = thumbShot(uc);
    return s.kind === 'demo' ? picOf(s) : picOf({ ...s, crop: s.mcrop ?? s.crop }, undefined);
};

/** The stylesheets the HTML pictures draw with (each record names its own), so their thumbnails look like the stories. */
const DEMO_STYLES = [...new Set(USE_CASES.filter((uc) => thumbShot(uc).kind === 'demo').flatMap((uc) => uc.styles ?? []))];

/**
 * /use-cases: every story, grouped as USE_CASE_GROUPS orders them (useCases.ts, the same records the Use cases menu and each
 * use-case page read), each group drawn by the /features hub's shared feature list (editorialRenderer `extrasListHTML`), here
 * with each story's hero as its thumbnail and one sentence of outcome. Each group's section id is its anchor
 * (`/use-cases#teams`). The page closes with the index pages' shared call to action.
 */
export function R11UseCasesIndexPage() {
  const bySlug = new Map(USE_CASES.map((uc) => [uc.slug, uc]));
  return (
    <R11Layout activeSlug="use-cases" mood="daybreak">
      <link rel="stylesheet" href="/r11/styles/editorial.css" />
      {DEMO_STYLES.map((name) => (
        <link key={name} rel="stylesheet" href={`/r11/styles/${name}.css`} />
      ))}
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
            style={{ paddingTop: i === 0 ? 48 : 72 }}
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
                        ? [{ pic: thumbOf(uc), title: escapeHtml(uc.title.replace(/\.$/, '')), text: escapeHtml(uc.summary), href: `/use-cases/${uc.slug}` }]
                        : [];
                    }),
                  ),
                }}
              />
            </div>
          </section>
        ))}

        <R11PageClose
          title="Pick a story and run it on your own machines."
          text="Every workflow above runs on your own subscriptions and hardware, with Happier Cloud or a Home you host."
          waitlist="use-cases-close"
          secondary={{ href: '/features', label: 'Browse all features' }}
        />
      </div>
      <Island
        name="r11-page-boot"
        component={R11PageBootIsland}
        props={{ page: 'features' }}
      />
    </R11Layout>
  );
}
