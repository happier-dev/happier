import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { USE_CASES } from '../r11/useCases';
import { STYLE } from '../r11/pages/html/features';
import { ZERO_TWO } from '../r11/engines/alpha-shim.js';

/**
 * /use-cases: every use case, read from the same records the Use cases menu and each use-case page use
 * (useCases.ts), in the /features hub's card list so both indexes look and behave alike.
 */
export function R11UseCasesIndexPage() {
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
              <h1>What people do with Happier.</h1>
              <p className="ed-hero__lede">
                Each use case follows one job from start to finish, through the
                real app and the features it relies on.
              </p>
              <div className="ed-acts">
                <button
                  type="button"
                  className="btn btn--solid"
                  data-open-waitlist="use-cases-hero"
                >
                  Join 0.3 Alpha
                </button>
                <a
                  className="ed-quiet"
                  href={ZERO_TWO.href}
                  target="_blank"
                  rel="noopener"
                >
                  <span>{ZERO_TWO.ask}</span> {ZERO_TWO.go} →
                </a>
              </div>
            </div>
          </div>
        </header>

        <section
          className="ed-sec"
          style={{ paddingTop: 48, paddingBottom: 96 }}
          aria-label="Use cases"
        >
          <div className="wrap">
            <ul
              className="ed-ex"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
                gap: 16,
                listStyle: 'none',
                padding: 0,
                margin: 0,
              }}
            >
              {USE_CASES.map((uc) => (
                <li key={uc.slug} className="ed-ex__item ed-ex__item--link">
                  <a className="ed-ex__link" href={`/use-cases/${uc.slug}`}>
                    <canvas
                      data-dot-icon={uc.icon}
                      data-size={36}
                      aria-hidden="true"
                    />
                    <h3>
                      {uc.label}
                      <span className="ed-ex__go" aria-hidden="true">
                        →
                      </span>
                    </h3>
                    <p>{uc.title}</p>
                  </a>
                </li>
              ))}
            </ul>
            <p style={{ marginTop: 40, textAlign: 'center' }}>
              <a className="ed-quiet" href="/features">
                <span>Looking for one feature?</span> Browse all features →
              </a>
            </p>
          </div>
        </section>
      </div>
      <Island
        name="r11-page-boot"
        component={R11PageBootIsland}
        props={{ page: 'features' }}
      />
    </R11Layout>
  );
}
