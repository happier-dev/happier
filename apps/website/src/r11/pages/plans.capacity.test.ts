// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.innerHTML = '';
});

async function openPlansPage(answer: () => Promise<Response>) {
  const fetchSpy = vi.fn(answer);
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
  const { HTML } = await import('./html/plans');
  document.body.innerHTML = HTML;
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

it('reads live availability once, uncached, and says Beta full instead of offering a full plan (U3)', async () => {
  const fetchSpy = await openPlansPage(async () =>
    Response.json({
      v: 1,
      plans: [
        { id: 'lite', full: true },
        { id: 'plus', full: false },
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

  expect(cta('lite').querySelector('a')).toBeNull();
  expect(cta('lite').textContent).toContain('Beta full');
  expect(cta('plus').querySelector('a')).not.toBeNull();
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
      plans: [{ id: 'lite', full: true }, { id: 'plus' }, { id: 'pro' }],
      teams: null,
    }),
  );

  expect(cta('lite').querySelector('a')).toBeNull();
  expect(cta('lite').textContent).toContain('Beta full');
  expect(cta('plus').querySelector('a')).not.toBeNull();
  expect(cta('team').textContent).not.toContain('Beta full');
  expect(capacityNote()).toBeNull();
});

it('keeps every plan offered and the static capacity note when the live read fails', async () => {
  await openPlansPage(async () => new Response('unavailable', { status: 503 }));

  for (const id of ['lite', 'plus', 'pro', 'team']) {
    expect(cta(id).querySelector('a')).not.toBeNull();
    expect(cta(id).textContent).not.toContain('Beta full');
  }
  expect(capacityNote()).not.toBeNull();
});

it('keeps the capacity note when a successful Plans response contains no availability facts', async () => {
  await openPlansPage(async () => Response.json({
    v: 1,
    plans: [{ id: 'lite' }, { id: 'plus' }, { id: 'pro' }],
  }));

  for (const id of ['lite', 'plus', 'pro', 'team']) {
    expect(cta(id).querySelector('a')).not.toBeNull();
  }
  expect(capacityNote()).not.toBeNull();
});
