/**
 * Seed generated results for Design tests and specimens, drawn like the session-flow lab: the "Pricing hero" result
 * (three variants of one screen) and the "Checkout flow" result (flow › step › state › case, in two variants).
 * Built through the real import path and schema.
 */
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import {
  DesignWorkV1Schema,
  type DesignWorkV1,
} from '../artifacts/designWorkV1.js';

const TOKENS = {
  '--sc-background': '#FFFDF9',
  '--sc-foreground': '#191714',
  '--sc-card': '#FFFFFF',
  '--sc-primary': '#E8590C',
  '--sc-primary-foreground': '#FFFFFF',
  '--sc-muted': '#F3EFE8',
  '--sc-muted-foreground': '#6F6A63',
  '--sc-border': '#E8E2D8',
  '--sc-radius': '12px',
};
const DARK = {
  ...TOKENS,
  '--sc-background': '#141210',
  '--sc-foreground': '#F2EEE8',
  '--sc-card': '#1D1A17',
  '--sc-muted': '#2A2622',
  '--sc-muted-foreground': '#A39C93',
  '--sc-border': '#332E29',
};

const CSS = `
.nav { height: 64px; padding: 0 56px; font-size: 14px; color: var(--sc-muted-foreground) }
.logo { color: var(--sc-foreground); font-weight: 700; font-size: 16px; margin-right: 20px }
.grow { flex: 1 }
.cta { height: 40px; padding: 0 18px; border-radius: 8px; font-size: 14px; font-weight: 600; color: var(--sc-primary-foreground); background: var(--sc-primary); border: 0 }
.ghost { height: 40px; padding: 0 18px; border-radius: 8px; font-size: 14px; font-weight: 600; color: var(--sc-foreground); background: var(--sc-card); border: 1px solid var(--sc-border) }
.hero { padding: 72px 120px 56px; gap: 48px }
.title { margin: 0; font-size: 56px; line-height: 1.05; font-weight: 700; letter-spacing: -0.03em; color: var(--sc-foreground) }
.lede { margin: 0; font-size: 18px; line-height: 1.5; color: var(--sc-muted-foreground); max-width: 560px }
.plans { padding: 20px; border-radius: 18px; background: var(--sc-muted); gap: 12px; min-width: 420px }
.plan { padding: 16px 18px; border-radius: var(--sc-radius); background: var(--sc-card); border: 1px solid var(--sc-border); font-size: 15px; color: var(--sc-foreground) }
.plan.on { border: 2px solid var(--sc-primary) }
.band { background: #191714; color: #FFFDF9 }
.band .title, .band .logo { color: #FFFDF9 }`;

function hero(variant: 'centered' | 'split' | 'band') {
  const plans = `<div data-name="PlanCard" data-component="PlanCard" class="plans" style="display: flex; flex-direction: column">
      <div class="plan">Personal · $0</div><div data-name="PlanCard · Team" class="plan on">Team · $12 / seat</div><div class="plan">Business · $24 / seat</div></div>`;
  const copy = `<h1 data-name="Headline" class="title">${variant === 'split' ? 'Pricing that grows with your team' : variant === 'band' ? 'Ship with a team of agents' : 'Your agents keep working. You keep moving.'}</h1>
      <p data-name="Lede" class="lede">Every plan runs on your own Machines. Team adds the shared inbox, reviews and handoff.</p>
      <div style="display: flex; gap: 10px"><button data-name="Start trial" class="cta">Start a 14-day trial</button><button class="ghost">Compare plans</button></div>`;
  return importDesignHtml(`<div data-name="Page"${variant === 'band' ? ' class="band"' : ''} style="display: flex; flex-direction: column">
    <nav data-name="Header" data-component="Header" class="nav" style="display: flex; align-items: center; gap: 22px"><b class="logo">happier</b><span>Product</span><span>Pricing</span><span>Docs</span><span class="grow"></span><button class="cta">Get started</button></nav>
    <section data-name="Hero" class="hero" style="display: flex; ${variant === 'split' ? 'align-items: center' : 'flex-direction: column; align-items: center; text-align: center'}">
      <div data-name="Copy" style="display: flex; flex-direction: column; gap: 18px; flex: 1">${copy}</div>${plans}
    </section></div>`);
}

const frame = (
  frameId: string,
  layerTree: ReturnType<typeof importDesignHtml>,
) => ({
  frameId,
  frameRevision: 1,
  layerTree,
  stylesheet: CSS,
  styles: {
    background: 'var(--sc-background)',
    color: 'var(--sc-foreground)',
    'font-family': 'system-ui, sans-serif',
  },
  viewportId: 'desktop',
});

const base = {
  v: 1 as const,
  kind: DESIGN_WORK_ARTIFACT_KIND_V1,
  viewports: [
    { id: 'desktop', name: 'Desktop', width: 1280, height: 720 },
    { id: 'mobile', name: 'Mobile', width: 390, height: 844 },
  ],
  themeModes: [
    { id: 'light', name: 'Light', kind: 'light' as const, tokens: TOKENS },
    { id: 'dark', name: 'Dark', kind: 'dark' as const, tokens: DARK },
  ],
  assets: [],
};

/** "Pricing hero": one screen in three variants (one level, the variant axis). */
export function createPricingHeroResult(): DesignWorkV1 {
  return DesignWorkV1Schema.parse({
    ...base,
    roots: ['hero'],
    nodes: {
      hero: {
        kind: 'screen',
        title: 'Pricing hero',
        children: ['v1', 'v2', 'v3'],
      },
      v1: { kind: 'variant', title: 'Centered', children: ['f1'] },
      v2: { kind: 'variant', title: 'Split', children: ['f2'] },
      v3: { kind: 'variant', title: 'Bold band', children: ['f3'] },
      f1: { kind: 'frame', title: 'Centered', children: [] },
      f2: { kind: 'frame', title: 'Split', children: [] },
      f3: { kind: 'frame', title: 'Bold band', children: [] },
    },
    frames: {
      f1: frame('f1', hero('centered')),
      f2: frame('f2', hero('split')),
      f3: frame('f3', hero('band')),
    },
  });
}

const payment = (title: string, note: string) =>
  importDesignHtml(`<section data-name="Payment" style="display: flex; flex-direction: column; gap: 14px; padding: 48px 64px">
  <h1 data-name="Title" class="title" style="font-size: 32px">Payment</h1>
  <p data-name="Notice" class="plan">${note}</p>
  <div data-name="Card number" class="plan">4000 0000 0000 0002</div>
  <button data-name="Pay" class="cta">${title}</button></section>`);

/** "Checkout flow": flow › step › state › case, two variants per case (N levels plus the variant axis). */
export function createCheckoutFlowResult(): DesignWorkV1 {
  const nodes: Record<
    string,
    {
      kind: 'screen' | 'variant' | 'state' | 'frame';
      title: string;
      children: string[];
    }
  > = {};
  const frames: Record<string, ReturnType<typeof frame>> = {};
  const steps = {
    plan: 'Plan',
    payment: 'Payment',
    account: 'Account',
    confirm: 'Confirm',
  } as const;
  const states: Record<string, Record<string, string[]>> = {
    payment: {
      default: [],
      filled: [],
      processing: [],
      error: ['Card declined', 'Expired card', 'Wrong CVC', 'Network'],
      secure: ['Challenge', 'Failed'],
      success: [],
    },
  };
  nodes.checkout = { kind: 'screen', title: 'Checkout', children: [] };
  for (const [stepId, stepTitle] of Object.entries(steps)) {
    nodes.checkout.children.push(stepId);
    nodes[stepId] = { kind: 'screen', title: stepTitle, children: [] };
    const stepStates = states[stepId] ?? { default: [] };
    for (const [stateId, cases] of Object.entries(stepStates)) {
      const stateNode = `${stepId}-${stateId}`;
      nodes[stepId]!.children.push(stateNode);
      const stateTitle =
        {
          default: 'Default',
          filled: 'Filled',
          processing: 'Processing',
          error: 'Error',
          secure: '3-D Secure',
          success: 'Success',
        }[stateId] ?? stateId;
      nodes[stateNode] = { kind: 'state', title: stateTitle, children: [] };
      const leaves = cases.length ? cases : [stateTitle];
      for (const caseTitle of leaves) {
        const caseNode = cases.length
          ? `${stateNode}-${caseTitle.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}`
          : stateNode;
        if (cases.length) {
          nodes[stateNode]!.children.push(caseNode);
          nodes[caseNode] = { kind: 'state', title: caseTitle, children: [] };
        }
        for (const [variant, variantTitle] of [
          ['1', 'Single column'],
          ['2', 'Summary'],
        ] as const) {
          const variantNode = `${caseNode}-v${variant}`;
          const frameId = `${variantNode}-frame`;
          nodes[caseNode]!.children.push(variantNode);
          nodes[variantNode] = {
            kind: 'variant',
            title: variantTitle,
            children: [frameId],
          };
          nodes[frameId] = { kind: 'frame', title: variantTitle, children: [] };
          frames[frameId] = frame(
            frameId,
            payment(
              stateTitle === 'Error' ? 'Try again · $144' : 'Pay $144',
              `${stepTitle} · ${caseTitle}`,
            ),
          );
        }
      }
    }
  }
  return DesignWorkV1Schema.parse({
    ...base,
    roots: ['checkout'],
    nodes,
    frames,
  });
}
