import { describe, expect, it } from 'vitest';
import { measuredArtifactBytes, measuredStorageCost, measuredVoice, type HomeEconomicsOverviewV1 } from '@happier-dev/protocol/home/economics';

import {
  buildHomeEconomicsStatement,
  listHomeEconomicsMonths,
} from './homeEconomicsStatement';

const cost = (
  parts: Partial<NonNullable<HomeEconomicsOverviewV1['costs']>>,
): NonNullable<HomeEconomicsOverviewV1['costs']> => {
  const row = {
    voiceCents: 0,
    analyticsCents: 0,
    growthCents: 0,
    alwaysOnCents: 0,
    sandboxCents: 0,
    storageCents: 0,
    relayCents: 0,
    resetsEstimatedCents: 0,
    measuredMask: 9,
    ...parts,
  };
  return {
    ...row,
    totalCents:
      row.voiceCents +
      row.storageCents +
      row.analyticsCents +
      row.growthCents +
      row.alwaysOnCents +
      row.sandboxCents +
      row.relayCents,
    ...(parts.totalCents === undefined ? {} : { totalCents: parts.totalCents }),
  };
};
const line = (
  statement: ReturnType<typeof buildHomeEconomicsStatement>,
  id: string,
) => statement.lines.find((entry) => entry.id === id);

describe('Economics months', () => {
  it('reads closed months whole and this month through today, in UTC days', () => {
    const months = listHomeEconomicsMonths(
      Date.UTC(2027, 0, 1, 23, 30),
      'en',
    );
    expect(months[0]).toMatchObject({
      key: '2027-01',
      fromDay: '2027-01-01',
      toDay: '2027-01-02',
      current: true,
      label: 'January 2027',
    });
    expect(months[1]).toMatchObject({
      key: '2026-12',
      fromDay: '2026-12-01',
      toDay: '2027-01-01',
      current: false,
    });
    expect(months.at(-1)!.key).toBe('2026-02');
  });
});

describe('Economics statement', () => {
  it('adds the month up from the source: revenue less fees and cost of service, then fixed costs', () => {
    const statement = buildHomeEconomicsStatement(
      {
        revenue: [
          {
            currency: 'usd',
            grossCents: 600_000,
            feeCents: 30_000,
            netCents: 570_000,
            feeEstimated: false,
          },
          {
            currency: 'usd',
            grossCents: 400_000,
            feeCents: 20_000,
            netCents: 380_000,
            feeEstimated: true,
          },
        ],
        costs: cost({ voiceCents: 75_000, storageCents: 25_000 }),
        fixedCosts: [
          {
            monthKey: '2027-06',
            category: 'Hosting',
            amountCents: 300_000,
            currency: 'usd',
          },
          {
            monthKey: '2027-06',
            category: 'Hosting',
            amountCents: 50_000,
            currency: 'usd',
          },
          {
            monthKey: '2027-06',
            category: 'Email',
            amountCents: 10_000,
            currency: 'usd',
          },
        ],
      },
      'en',
    );

    expect(line(statement, 'revenue-usd')).toMatchObject({
      amount: '$10,000.00',
      aux: '100%',
    });
    expect(line(statement, 'fees-usd')).toMatchObject({
      amount: '−$500.00',
      aux: '5.0%',
      estimated: true,
    });
    expect(line(statement, 'cost-of-service')).toMatchObject({
      amount: '−$1,000.00',
      aux: '10.0%',
    });
    expect(line(statement, 'gross-profit')).toMatchObject({
      amount: '$8,500.00',
      aux: '85.0%',
    });
    expect(line(statement, 'fixed-usd')).toMatchObject({
      amount: '−$3,600.00',
    });
    expect(line(statement, 'operating-profit')).toMatchObject({
      amount: '$4,900.00',
      aux: '49.0%',
      weight: 'total',
    });
    expect(statement.facts.map((fact) => fact.value)).toEqual([
      // The payment fees are an estimate, so what depends on them is marked as one.
      '$9,500.00',
      '≈85.0%',
      '≈$4,900.00',
    ]);
    // Only the features that cost something, largest first; categories summed.
    expect(
      statement.costLines.map((entry) => [
        entry.id,
        entry.amount,
        entry.aux,
      ]),
    ).toEqual([
      ['cost-voiceCents', '$750.00', '75.0%'],
      ['cost-storageCents', '$250.00', '25.0%'],
    ]);
    expect(
      statement.fixedLines.map((entry) => [entry.label, entry.amount]),
    ).toEqual([
      ['Hosting', '$3,500.00'],
      ['Email', '$100.00'],
    ]);
    expect(statement.incomplete).toBe(false);
    expect(statement.empty).toBe(false);
  });

  it('says the costs are incomplete when a daily snapshot is missing, and shows a loss as a loss', () => {
    const statement = buildHomeEconomicsStatement(
      {
        revenue: [
          {
            currency: 'usd',
            grossCents: 1_000,
            feeCents: 0,
            netCents: 1_000,
            feeEstimated: true,
          },
        ],
        costs: cost({ voiceCents: 5_000, measuredMask: 0 }),
        fixedCosts: [],
      },
      'en',
    );

    expect(statement.incomplete).toBe(true);
    expect(line(statement, 'cost-of-service')).toMatchObject({
      estimated: true,
    });
    expect(line(statement, 'operating-profit')).toMatchObject({
      amount: '−$40.00',
      tone: 'negative',
    });
    expect(statement.facts[2]).toMatchObject({
      value: '≈−$40.00',
      tone: 'danger',
    });
  });

  it('does not read a month with revenue and no cost snapshot as complete profit (E05-02)', () => {
    const statement = buildHomeEconomicsStatement(
      {
        revenue: [{ currency: 'usd', grossCents: 2_000, feeCents: 100, netCents: 1_900, feeEstimated: false }],
        costs: null,
        fixedCosts: [],
      },
      'en',
    );

    expect(statement.incomplete).toBe(true);
    expect(line(statement, 'cost-of-service')).toMatchObject({ estimated: true });
    // Nobody has counted the costs, so no profit is stated at all.
    expect(line(statement, 'operating-profit')).toMatchObject({ amount: '—', weight: 'total' });
  });

  it.each([
    [measuredVoice, false],
    [measuredVoice | measuredArtifactBytes, false],
    [measuredStorageCost, true],
  ])('marks costs and profit as estimated for partial measurement mask %i', (measuredMask, voiceEstimated) => {
    const statement = buildHomeEconomicsStatement({
      revenue: [{ currency: 'usd', grossCents: 2_000, feeCents: 100, netCents: 1_900, feeEstimated: false }],
      costs: cost({ voiceCents: 300, measuredMask }),
      fixedCosts: [],
    }, 'en');

    expect(statement.incomplete).toBe(true);
    expect(line(statement, 'cost-of-service')).toMatchObject({ estimated: true, amountSub: expect.any(String) });
    expect(line(statement, 'gross-profit')).toMatchObject({ estimated: true });
    expect(line(statement, 'operating-profit')).toMatchObject({ estimated: true });
    const voice = statement.costLines.find(entry => entry.id === 'cost-voiceCents');
    expect(voice).toBeDefined();
    expect(voice?.estimated ?? false).toBe(voiceEstimated);
  });

  it('carries estimated payment fees into the profit lines that subtract them', () => {
    const statement = buildHomeEconomicsStatement(
      {
        revenue: [{ currency: 'usd', grossCents: 2_000, feeCents: 120, netCents: 1_880, feeEstimated: true }],
        costs: cost({ voiceCents: 300 }),
        fixedCosts: [],
      },
      'en',
    );

    expect(statement.incomplete).toBe(false);
    expect(line(statement, 'gross-profit')).toMatchObject({ estimated: true });
    expect(line(statement, 'operating-profit')).toMatchObject({ estimated: true });
  });

  it('keeps a month with no money and no costs as an empty month, not an incomplete one', () => {
    const statement = buildHomeEconomicsStatement({ revenue: [], costs: null, fixedCosts: [] }, 'en');

    expect(statement).toMatchObject({ empty: true, incomplete: false });
  });

  it('gives no profit when the money is in more than one currency, rather than adding them up', () => {
    const statement = buildHomeEconomicsStatement(
      {
        revenue: [
          {
            currency: 'usd',
            grossCents: 1_000,
            feeCents: 0,
            netCents: 1_000,
            feeEstimated: false,
          },
          {
            currency: 'EUR',
            grossCents: 2_000,
            feeCents: 0,
            netCents: 2_000,
            feeEstimated: false,
          },
        ],
        costs: null,
        fixedCosts: [],
      },
      'en',
    );

    expect(
      statement.lines
        .filter((entry) => entry.id.startsWith('revenue-'))
        .map((entry) => [entry.sub, entry.amount]),
    ).toEqual([
      ['USD', '$10.00'],
      ['EUR', '€20.00'],
    ]);
    expect(line(statement, 'operating-profit')).toMatchObject({
      amount: '—',
    });
    expect(statement.facts.map((fact) => fact.value)).toEqual(['—', '—', '—']);
  });

  it('is empty when nothing was earned or spent', () => {
    expect(
      buildHomeEconomicsStatement(
        { revenue: [], costs: null, fixedCosts: [] },
        'en',
      ).empty,
    ).toBe(true);
  });
});
