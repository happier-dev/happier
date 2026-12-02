/**
 * Seed Work for Design tests and specimens: the "Pricing page refresh" the design labs draw (a Pricing page at two
 * linked viewports plus an independent Checkout scene, an Onboarding page and a Components page), built through the
 * real import path and schema so it is a Work the product could hold.
 */
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import {
  importDesignHtml,
  type DesignLayerTreeV1,
} from '../artifacts/designMarkup.js';
import {
  DesignWorkV1Schema,
  type DesignWorkV1,
} from '../artifacts/designWorkV1.js';

const tier = (
  name: string,
  price: string,
  per: string,
  desc: string,
  features: string[],
  cta: string,
  featured = false,
) => `
<article data-name="${name} card" class="tier${featured ? ' feat' : ''}" style="display: flex; flex-direction: column; gap: 10px">
  ${featured ? '<span data-name="Badge" class="badge">Most popular</span>' : ''}
  <b data-name="Name" class="name">${name}</b>
  <div data-name="Price" class="price" style="display: flex; align-items: baseline; gap: 6px"><span class="amount">${price}</span><small class="per">${per}</small></div>
  <p data-name="Description" class="desc">${desc}</p>
  <ul data-name="Features" class="features">${features.map((feature) => `<li>${feature}</li>`).join('')}</ul>
  <button data-name="${cta}" data-component="Button" class="cta${featured ? ' primary' : ''}">${cta}</button>
</article>`;

const PRICING_HTML = `
<nav data-name="Nav" data-component="Nav" class="nav" style="display: flex; align-items: center; gap: 28px">
  <b data-name="Logo" class="logo">Happier</b><span class="link">Product</span><span class="link">Docs</span><span class="link on">Pricing</span>
  <span class="grow"></span><span class="link">Sign in</span><button data-name="Get started" class="cta primary small">Get started</button>
  <span data-name="Menu" class="menu"></span>
</nav>
<section data-name="Hero" class="hero" style="display: flex; flex-direction: column; align-items: center; gap: 18px">
  <h1 data-name="Headline" class="headline">Plans that grow with your agents</h1>
  <p data-name="Subhead" class="subhead">Start free on your own machines. Bring your Team when sessions get shared.</p>
  <div data-name="Billing toggle" data-component="Toggle" class="toggle" style="display: flex"><span class="opt on">Monthly</span><span class="opt">Yearly <i class="save">−20%</i></span></div>
</section>
<div data-name="Tiers" class="tiers" style="display: flex; flex-wrap: wrap; gap: 32px">
  ${tier('Free', '$0', 'forever', 'For trying agents on your own machine.', ['Unlimited sessions', 'Phone, web and desktop', 'Your machines only'], 'Start free')}
  ${tier('Pro', '$12', '/ month', 'For people who run agents all day.', ['Voice and side questions', 'Reviews on every commit', 'Priority relay'], 'Go Pro')}
  ${tier('Team', '$24', '/ seat / month', 'Shared sessions for the whole Team.', ['Shared sessions and Projects', 'Team permissions', 'Design works and Reviews'], 'Start a Team', true)}
</div>`;

const PRICING_CSS = `
.nav { height: 96px; padding: 0 clamp(20px, 6.6cqw, 96px); font-size: 17px; color: var(--sc-muted-foreground) }
.logo { color: var(--sc-foreground); font-size: 21px; font-weight: 600; margin-right: 16px }
.link.on { color: var(--sc-foreground); font-weight: 600 }
.grow { flex: 1 }
.hero { padding: clamp(28px, 3.9cqw, 56px) clamp(24px, 8.3cqw, 120px) clamp(24px, 3.3cqw, 48px); text-align: center }
.headline { margin: 0; font-family: "Instrument Serif", Georgia, "Times New Roman", serif; font-weight: 400; font-size: clamp(30px, 5.4cqw, 76px); line-height: 1.05; letter-spacing: -0.01em; color: var(--sc-foreground) }
.subhead { margin: 0; max-width: 640px; font-size: clamp(15px, 1.3cqw, 19px); line-height: 1.45; color: var(--sc-muted-foreground) }
.toggle { padding: 4px; border-radius: 999px; background: var(--sc-muted); font-size: 15px }
.opt { padding: 8px 22px; border-radius: 999px; color: var(--sc-muted-foreground) }
.opt.on { background: var(--sc-card); color: var(--sc-foreground); font-weight: 600; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08) }
.save { font-style: normal; color: #9A6A12 }
.tiers { padding: 0 clamp(20px, 10cqw, 144px) 72px; align-items: stretch }
.tier { position: relative; flex: 1 1 260px; padding: clamp(20px, 2.5cqw, 36px); border-radius: var(--sc-radius); background: var(--sc-card); box-shadow: inset 0 0 0 1px var(--sc-border) }
.tier.feat { box-shadow: inset 0 0 0 3px var(--sc-primary), 0 18px 48px rgba(30, 43, 37, 0.10) }
.badge { position: absolute; right: 32px; top: 34px; padding: 2px 14px; border-radius: 999px; font-size: 14px; font-weight: 600; color: #6A4A06; background: #FBEACB }
.name { font-size: 22px; font-weight: 600; color: var(--sc-foreground) }
.amount { font-size: 56px; line-height: 1; font-weight: 600; letter-spacing: -0.02em; color: var(--sc-foreground) }
.per, .desc { font-size: 17px; color: var(--sc-muted-foreground) }
.desc { margin: 0 }
.features { margin: 8px 0 18px; padding: 0 0 0 22px; flex-grow: 1; font-size: 17px; line-height: 1.7; color: var(--sc-foreground) }
.cta { height: 56px; padding: 0 28px; border-radius: calc(var(--sc-radius) - 4px); font-size: 17px; font-weight: 600; color: var(--sc-foreground); background: var(--sc-card); border: 1px solid var(--sc-border) }
.cta.primary { color: var(--sc-primary-foreground); background: var(--sc-primary); border-color: var(--sc-primary) }
.menu { display: none; width: 22px; height: 14px; border-top: 2px solid var(--sc-foreground); border-bottom: 2px solid var(--sc-foreground) }
@media (max-width: 600px) {
  .nav { height: 64px; padding: 0 20px }
  .link, .cta.small { display: none }
  .menu { display: block }
  .hero { padding: 28px 20px 24px }
  .subhead { font-size: 15px }
  .tiers { padding: 0 20px 48px; gap: 16px }
  .badge { right: 20px; top: 22px }
  .amount { font-size: 44px }
  .per, .desc, .features { font-size: 15px }
  .cta { height: 48px; font-size: 16px }
}
.cta.small { height: 44px; padding: 0 20px; font-size: 15px }`;

const CHECKOUT_HTML = `
<span data-name="Back" class="back">‹ Pricing</span>
<div data-name="Title" class="ptitle" style="display: flex; flex-direction: column; gap: 4px"><b class="serif">Team plan</b><span class="mut">Shared sessions for 5 people</span></div>
<div data-name="Summary" class="card" style="display: flex; flex-direction: column">
  <div class="row"><span>Seats</span><span class="step">− 5 +</span></div>
  <div class="row"><span>$24 × 5</span><span>$120</span></div>
  <div class="row"><span>Billed monthly</span><span class="link">Change</span></div>
  <div class="row total"><span>Total</span><span>$120 / mo</span></div>
</div>
<button data-name="Continue to payment" class="cta primary wide">Continue to payment</button>
<p data-name="Fine print" class="fine">Cancel anytime. Seats change at the next bill.</p>`;

const CHECKOUT_CSS = `
.back { display: block; padding: 28px 28px 0; font-size: 15px; font-weight: 600; color: var(--sc-primary) }
.ptitle { padding: 24px 28px 28px }
.serif { font-family: "Instrument Serif", Georgia, serif; font-weight: 400; font-size: 40px; line-height: 1.1; color: var(--sc-foreground) }
.mut { font-size: 15px; color: var(--sc-muted-foreground) }
.card { margin: 0 28px 28px; padding: 4px 22px; border-radius: var(--sc-radius); background: var(--sc-card); box-shadow: inset 0 0 0 1px var(--sc-border) }
.row { display: flex; justify-content: space-between; align-items: center; min-height: 52px; font-size: 15px; color: var(--sc-foreground); border-top: 1px solid var(--sc-muted) }
.row.total { font-weight: 600; font-size: 17px }
.link { color: var(--sc-primary); font-weight: 600 }
.step { font-weight: 600 }
.cta { display: block; width: calc(100% - 56px); margin: 0 28px; height: 56px; border-radius: calc(var(--sc-radius) - 4px); font-size: 16px; font-weight: 600; color: var(--sc-primary-foreground); background: var(--sc-primary); border: 0 }
.fine { margin: 16px 28px 0; text-align: center; font-size: 13px; color: var(--sc-muted-foreground) }`;

export const PRICING_TOKENS_LIGHT: Readonly<Record<string, string>> = {
  '--sc-background': '#FAF7F2',
  '--sc-foreground': '#1E2B25',
  '--sc-card': '#FFFFFF',
  '--sc-primary': '#2D4A3E',
  '--sc-primary-foreground': '#F7F3EA',
  '--sc-accent': '#E9B44C',
  '--sc-muted': '#EFEAE1',
  '--sc-muted-foreground': '#6B746F',
  '--sc-border': '#E3DDD2',
  '--sc-radius': '14px',
};

export const PRICING_TOKENS_DARK: Readonly<Record<string, string>> = {
  ...PRICING_TOKENS_LIGHT,
  '--sc-background': '#141A17',
  '--sc-foreground': '#EDEAE3',
  '--sc-card': '#1C2420',
  '--sc-muted': '#26302B',
  '--sc-muted-foreground': '#9AA39E',
  '--sc-border': '#2E3833',
};

function frame(
  frameId: string,
  layerTree: DesignLayerTreeV1,
  stylesheet: string,
  viewportId?: string,
) {
  return {
    frameId,
    frameRevision: 1,
    layerTree,
    stylesheet,
    styles: {
      background: 'var(--sc-background)',
      color: 'var(--sc-foreground)',
      'font-family': 'system-ui, sans-serif',
    },
    ...(viewportId ? { viewportId } : {}),
  };
}

/** The lab's Work. Layer ids are generated by the import path; find layers by their `data-name`. */
export function createPricingWork(): DesignWorkV1 {
  const blank = (title: string) =>
    importDesignHtml(
      `<section data-name="${title}" style="padding: 48px"><h1 data-name="Title">${title}</h1></section>`,
    );
  return DesignWorkV1Schema.parse({
    v: 1,
    kind: DESIGN_WORK_ARTIFACT_KIND_V1,
    roots: ['pricing', 'onboarding', 'components'],
    nodes: {
      pricing: {
        kind: 'screen',
        title: 'Pricing',
        children: ['pricing-page', 'checkout'],
      },
      'pricing-page': { kind: 'frame', title: 'Pricing', children: [] },
      checkout: { kind: 'frame', title: 'Checkout', children: [] },
      onboarding: {
        kind: 'screen',
        title: 'Onboarding',
        children: ['welcome', 'connect'],
      },
      welcome: { kind: 'frame', title: 'Welcome', children: [] },
      connect: { kind: 'frame', title: 'Connect a machine', children: [] },
      components: { kind: 'screen', title: 'Components', children: [] },
    },
    frames: {
      'pricing-page': frame(
        'pricing-page',
        importDesignHtml(PRICING_HTML),
        PRICING_CSS,
      ),
      checkout: frame(
        'checkout',
        importDesignHtml(CHECKOUT_HTML),
        CHECKOUT_CSS,
        'mobile',
      ),
      welcome: frame('welcome', blank('Welcome'), ''),
      connect: frame('connect', blank('Connect a machine'), ''),
    },
    viewports: [
      { id: 'desktop', name: 'Desktop', width: 1440, height: 900 },
      { id: 'mobile', name: 'Mobile', width: 390, height: 844 },
    ],
    themeModes: [
      {
        id: 'light',
        name: 'Light',
        kind: 'light',
        tokens: PRICING_TOKENS_LIGHT,
      },
      { id: 'dark', name: 'Dark', kind: 'dark', tokens: PRICING_TOKENS_DARK },
    ],
    assets: [],
  });
}

/** The id of the first layer named `name` in a frame. */
export function layerIdByName(
  work: DesignWorkV1,
  frameId: string,
  name: string,
): string {
  const nodes = work.frames[frameId]?.layerTree.nodes ?? {};
  const found = Object.entries(nodes).find(
    ([, layer]) =>
      layer.kind === 'element' && layer.attributes['data-name'] === name,
  );
  if (!found) throw new Error(`No layer named ${name} in ${frameId}`);
  return found[0];
}
