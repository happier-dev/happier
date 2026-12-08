import { useEffect, useMemo, useState } from 'react';

import { CodeOutput, CopyButton, TextArea, TextInput } from './controls';
import {
  buildMetaTags,
  displayUrl,
  truncateToWidth,
  type Measure,
} from './serp';

/** Google's desktop result: title in 20px Arial cut near 600px, snippet in 14px Arial cut near two lines (~920px). */
const TITLE_FONT = { css: '20px Arial, sans-serif', size: 20, limit: 600 };
const DESC_FONT = { css: '14px Arial, sans-serif', size: 14, limit: 920 };

/**
 * Text width in the browser's own Arial. The server and the first client render use an average-glyph estimate so the
 * markup matches; the canvas measure replaces it right after hydration.
 */
function useMeasure(font: { css: string; size: number }): Measure {
  const [measure, setMeasure] = useState<Measure>(
    () => (text: string) => text.length * font.size * 0.5,
  );
  useEffect(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return;
    context.font = font.css;
    setMeasure(() => (text: string) => context.measureText(text).width);
  }, [font.css]);
  return measure;
}

function Meter({
  chars,
  width,
  limit,
  range,
}: {
  chars: number;
  width: number;
  limit: number;
  range?: string;
}) {
  const over = width > limit;
  return (
    <span className="tl-meter" data-over={over ? '' : undefined}>
      <span className="tnum">{chars}</span> characters ·{' '}
      <span className="tnum">{Math.round(width)}</span> / {limit} px
      {range ? <span className="tl-meter__range"> · aim for {range}</span> : null}
      <span className="tl-meter__bar" aria-hidden="true">
        <span style={{ width: `${Math.min(100, (width / limit) * 100)}%` }} />
      </span>
    </span>
  );
}

function CardImage({
  src,
  ratio = '1.91 / 1',
}: {
  src: string;
  ratio?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) {
    return (
      <div className="sc-img sc-img--empty" style={{ aspectRatio: ratio }}>
        <span>{failed ? 'Image did not load' : 'No og:image'}</span>
      </div>
    );
  }
  return (
    <img
      className="sc-img"
      style={{ aspectRatio: ratio }}
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

const EXAMPLE = {
  title: 'Acme: fast, cacheable builds for monorepos',
  description:
    'Acme is an open-source build tool that caches every task and rebuilds only what changed in your monorepo.',
  url: 'https://acme.dev/docs/quickstart',
  siteName: 'Acme',
  image: '',
};

export function SerpPreviewIsland() {
  const [form, setForm] = useState(EXAMPLE);
  const set = (key: keyof typeof EXAMPLE) => (value: string) =>
    setForm((current) => ({ ...current, [key]: value }));
  const measureTitle = useMeasure(TITLE_FONT);
  const measureDesc = useMeasure(DESC_FONT);

  const title = form.title.trim() || 'Add a page title';
  const description =
    form.description.trim() ||
    'Add a meta description. Without one, Google picks a passage from the page.';
  const { host, crumbs } = displayUrl(form.url);
  const site = form.siteName.trim() || host;
  const image = form.image.trim();

  const titleCut = truncateToWidth(title, TITLE_FONT.limit, measureTitle);
  const descCut = truncateToWidth(description, DESC_FONT.limit, measureDesc);
  const tags = useMemo(() => buildMetaTags(form), [form]);
  const breadcrumb = [`https://${host}`, ...crumbs].join(' › ');

  return (
    <div className="tl-split">
      <div className="tl-form">
        <div className="tl-group">
          <TextInput
            label="Title"
            value={form.title}
            onChange={set('title')}
            placeholder="What the page is, then who it is from"
            hint={
              <Meter
                chars={form.title.trim().length}
                width={measureTitle(form.title.trim())}
                limit={TITLE_FONT.limit}
                range="50–60 characters"
              />
            }
          />
          <TextArea
            label="Meta description"
            value={form.description}
            onChange={set('description')}
            rows={3}
            placeholder="One or two sentences that answer the searcher’s question."
            hint={
              <Meter
                chars={form.description.trim().length}
                width={measureDesc(form.description.trim())}
                limit={DESC_FONT.limit}
              />
            }
          />
          <TextInput
            label="Page URL"
            type="url"
            value={form.url}
            onChange={set('url')}
            placeholder="https://example.com/page"
          />
          <TextInput
            label="Site name"
            value={form.siteName}
            onChange={set('siteName')}
            placeholder="Example"
          />
          <TextInput
            label="Share image URL"
            type="url"
            value={form.image}
            onChange={set('image')}
            placeholder="https://example.com/og.png"
            hint="1200 × 630 px works everywhere. The preview loads it straight from that address."
          />
        </div>
        <CodeOutput
          label="meta tags"
          text={tags}
          actions={<CopyButton text={tags} />}
        />
      </div>

      <div className="tl-side tl-previews">
        <section className="tl-prev" aria-label="Google desktop result">
          <h2 className="tl-prev__label">Google · desktop</h2>
          <div className="g g--desk">
            <div className="g__site">
              <span className="g__fav" aria-hidden="true">
                {site.charAt(0).toUpperCase()}
              </span>
              <span className="g__who">
                <span className="g__name">{site}</span>
                <span className="g__url">{breadcrumb}</span>
              </span>
            </div>
            <h3 className="g__title">{titleCut.text}</h3>
            <p className="g__desc">{descCut.text}</p>
          </div>
        </section>

        <section className="tl-prev" aria-label="Google mobile result">
          <h2 className="tl-prev__label">Google · mobile</h2>
          <div className="g g--mob">
            <div className="g__site">
              <span className="g__fav" aria-hidden="true">
                {site.charAt(0).toUpperCase()}
              </span>
              <span className="g__who">
                <span className="g__name">{site}</span>
                <span className="g__url">{breadcrumb}</span>
              </span>
            </div>
            <h3 className="g__title">{title}</h3>
            <p className="g__desc">{description}</p>
          </div>
        </section>

        <div className="tl-cards2">
          <section className="tl-prev" aria-label="Open Graph link preview">
            <h2 className="tl-prev__label">
              Open Graph · Facebook, iMessage, Slack
            </h2>
            <div className="sc sc--og">
              <CardImage src={image} />
              <div className="sc__body">
                <span className="sc__host">{host.toUpperCase()}</span>
                <strong className="sc__title">{title}</strong>
                <span className="sc__desc">{description}</span>
              </div>
            </div>
          </section>

          <section className="tl-prev" aria-label="X link card">
            <h2 className="tl-prev__label">X</h2>
            {image ? (
              <div className="sc sc--x">
                <div className="sc__frame">
                  <CardImage src={image} />
                  <span className="sc__pill">{title}</span>
                </div>
                <span className="sc__from">From {host}</span>
              </div>
            ) : (
              <div className="sc sc--xs">
                <div
                  className="sc-img sc-img--empty sc__thumb"
                  aria-hidden="true"
                />
                <div className="sc__body">
                  <span className="sc__host">{host}</span>
                  <strong className="sc__title">{title}</strong>
                  <span className="sc__desc">{description}</span>
                </div>
              </div>
            )}
          </section>

          <section className="tl-prev" aria-label="LinkedIn post preview">
            <h2 className="tl-prev__label">LinkedIn</h2>
            <div className="sc sc--li">
              <CardImage src={image} />
              <div className="sc__body">
                <strong className="sc__title">{title}</strong>
                <span className="sc__host">{host}</span>
              </div>
            </div>
          </section>

          <section className="tl-prev" aria-label="Discord embed">
            <h2 className="tl-prev__label">Discord</h2>
            <div className="sc sc--dc">
              <span className="sc__site">{site}</span>
              <strong className="sc__title sc__title--link">{title}</strong>
              <span className="sc__desc">{description}</span>
              <CardImage src={image} />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
