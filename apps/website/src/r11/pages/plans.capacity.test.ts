// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = '';
});

async function openPlansPage(answer: () => Promise<Response>) {
  const fetchSpy = vi.fn(answer);
  const teams = catalog.config.teams!;
  const seatPlan = catalog.config.plans.find(plan => plan.id === teams.limitsFromPlanId)!;
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', {
    ...catalog.config,
    baseLimits: catalog.free.limits,
    teams: { ...teams, limits: seatPlan.limits },
  });
  vi.stubGlobal(
    '__HAPPIER_PUBLIC_PLANS_URL__',
    'https://api.example.test/v1/plans',
  );
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
  }));
  // jsdom has no canvas: the Team seat row paints badges on load, so its 2D context is a no-op stand-in.
  const inert = (): unknown =>
    new Proxy(() => {}, { get: () => inert(), apply: () => inert() });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => inert() as CanvasRenderingContext2D,
  );
  const { render } = await import('../../entry-server');
  // The built page carries <html lang>; plans.js formats numbers and plurals in that locale.
  document.documentElement.lang = 'en';
  document.body.innerHTML = render('/plans');
  document
    .querySelectorAll('canvas, [data-stage]')
    .forEach((node) => node.remove());
  await import('./plans.js');
  await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 0));
  return fetchSpy;
}

const cta = (id: string) =>
  document.querySelector<HTMLElement>(`[data-plan-cta="${id}"]`)!;
const capacityNote = () => document.querySelector('[data-plans-capacity-note]');

it('shows a complete seat estimate when stepping from Team Free to paid', async () => {
  await openPlansPage(async () => Response.json({ v: 1, plans: [] }));

  const fewer = document.querySelector<HTMLButtonElement>('[data-seat-less]')!;
  const more = document.querySelector<HTMLButtonElement>('[data-seat-more]')!;
  const bill = document.querySelector('[data-seat-bill]')!;
  const note = document.querySelector('[data-seat-note]')!;
  const { freeMaxMembers, seatPriceMinor, maxFreeGuestsPerPaidSeat } = catalog.team;
  const paidSeats = freeMaxMembers + 1;
  const formatter = new Intl.NumberFormat('en', {
    style: 'currency',
    currency: catalog.currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });

  fewer.click();
  fewer.click();
  expect(bill.textContent).toBe(formatter.format(0));
  // The same people cost their seats once the Team pays or outgrows Team Free with a guest.
  expect(note.textContent).toContain(`${formatter.format(freeMaxMembers * seatPriceMinor / 100)} as a paid Team`);
  expect(note.textContent).not.toMatch(/\{\w+\}/);
  more.click();

  expect(bill.textContent).toBe(formatter.format(paidSeats * seatPriceMinor / 100));
  expect(note.textContent).toContain(`${paidSeats} seats`);
  expect(note.textContent).toContain(`${paidSeats * maxFreeGuestsPerPaidSeat} free guests`);
  expect(note.textContent).not.toMatch(/\{\w+\}/);
});

it('reads live availability once, uncached, and says Beta full instead of offering a full plan (U3)', async () => {
  const fetchSpy = await openPlansPage(async () =>
    Response.json({
      v: 1,
      plans: [
        { id: 'plus', full: true },
        { id: 'pro', full: false },
      ],
      teams: { full: true },
    }),
  );

  expect(fetchSpy).toHaveBeenCalledTimes(1);
  const [url, init] = fetchSpy.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  expect(new URL(url).searchParams.get('availability')).toBe('true');
  expect(init.cache).toBe('no-store');

  expect(cta('plus').querySelector('a')).toBeNull();
  expect(cta('plus').textContent).toContain('Beta full');
  expect(cta('pro').querySelector('a')).not.toBeNull();
  // Paid Team seats are full, but Team Free stays open from the same button.
  expect(cta('team').querySelector('a')).not.toBeNull();
  expect(cta('team').textContent).toContain('Beta full');
  expect(capacityNote()).toBeNull();
});

it('says Beta full for a capped plan when an uncapped sibling carries no full fact', async () => {
  // The Home names `full` only for a plan with a capacity limit (PlanDefinitionV1 `full` is optional).
  await openPlansPage(async () =>
    Response.json({
      v: 1,
      plans: [{ id: 'plus', full: true }, { id: 'pro' }],
      teams: null,
    }),
  );

  expect(cta('plus').querySelector('a')).toBeNull();
  expect(cta('plus').textContent).toContain('Beta full');
  expect(cta('pro').querySelector('a')).not.toBeNull();
  expect(cta('team').textContent).not.toContain('Beta full');
  expect(capacityNote()).toBeNull();
});

it('keeps keyboard focus at the Plus status when the focused purchase link becomes unavailable', async () => {
  let resolveAvailability!: (response: Response) => void;
  const availability = new Promise<Response>(resolve => { resolveAvailability = resolve; });
  await openPlansPage(() => availability);

  const purchaseLink = cta('plus').querySelector('a')!;
  purchaseLink.focus();
  expect(document.activeElement).toBe(purchaseLink);
  resolveAvailability(Response.json({ plans: [{ id: 'plus', full: true }] }));

  await vi.waitFor(() => expect(cta('plus').querySelector('a')).toBeNull());
  expect(document.activeElement).toBe(cta('plus').querySelector('p'));
  expect(document.activeElement?.textContent).toContain('Beta full');
  expect(cta('pro').querySelector('a')).not.toBeNull();
});

it('keeps every plan offered and the static capacity note when the live read fails', async () => {
  await openPlansPage(async () => new Response('unavailable', { status: 503 }));

  for (const id of ['plus', 'pro', 'team']) {
    expect(cta(id).querySelector('a')).not.toBeNull();
    expect(cta(id).textContent).not.toContain('Beta full');
  }
  expect(capacityNote()).not.toBeNull();
});

it('keeps the capacity note when a successful Plans response contains no availability facts', async () => {
  await openPlansPage(async () => Response.json({
    v: 1,
    plans: [{ id: 'plus' }, { id: 'pro' }],
  }));

  for (const id of ['plus', 'pro', 'team']) {
    expect(cta(id).querySelector('a')).not.toBeNull();
  }
  expect(capacityNote()).not.toBeNull();
});
