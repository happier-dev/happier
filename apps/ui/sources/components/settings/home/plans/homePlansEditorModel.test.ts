import { describe, expect, it } from 'vitest';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import {
  homePlanLimitPath,
  homePlansEditorReadFixture,
} from '@/dev/testkit/fixtures/homePlansEditorFixtures';

import {
  buildHomePlansFields,
  buildHomePlansReview,
  EMPTY_HOME_PLANS_DRAFT,
  homePlansChangeInput,
  parseHomePlansDay,
  resolveHomePlansCell,
  settleHomePlansDraftEntry,
  summarizeHomePlansDraft,
  type HomePlansDraft,
  type HomePlansDraftEntry,
} from './homePlansEditorModel';

const PLUS_PINS = homePlanLimitPath('plus', 'pinnedSessions');
const PRO_PINS = homePlanLimitPath('pro', 'pinnedSessions');
const PLUS_FILES = homePlanLimitPath('plus', 'artifactStorageBytes');
const PRO_SESSIONS = homePlanLimitPath('pro', 'sessionRetentionDays');
const PRO_SERVERS = homePlanLimitPath('pro', 'includedManagedServers');
const OVERRIDES = {
  [PLUS_PINS]: 150,
  [PLUS_FILES]: 10_000_000_000,
  graceDays: 60,
};

const fields = buildHomePlansFields(
  homePlansEditorReadFixture({ overrides: OVERRIDES }),
);
const fieldAt = (path: string) =>
  fields.ordered.find((field) => field.path === path)!;
const draftOf = (
  entries: Record<string, HomePlansDraftEntry>,
  resetAll = false,
): HomePlansDraft => ({ resetAll, entries });
const cellAt = (path: string, draft: HomePlansDraft = EMPTY_HOME_PLANS_DRAFT) =>
  resolveHomePlansCell(fields, fieldAt(path), draft, 'en');
const text = (value: string): HomePlansDraftEntry => ({
  kind: 'text',
  text: value,
});

describe('homePlansEditorModel', () => {
  it('gives every plan a column and leaves out limits that have no plan fact', () => {
    expect(fields.columns.map((column) => column.id)).toEqual(
      HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map((plan) => plan.id),
    );
    expect(fields.sections.map((section) => section.id)).toEqual([
      'storage',
      'runs',
      'alwaysOn',
      'growth',
      'subscriberCaps',
      'teamSubscriberCap',
      'grace',
    ]);
    expect(
      fields.ordered.some((field) => field.path.endsWith('hostedHomesMax')),
    ).toBe(false);
    expect(fields.overriddenCount).toBe(3);
    expect(fields.teamPlanName).toBe('Pro');
  });

  it('offers "No limit" only where the protocol holds it: never on a limit the Home spends on, nor the grace days', () => {
    expect(fieldAt(PRO_PINS).allowsNoLimit).toBe(true);
    expect(fieldAt(PRO_SESSIONS).allowsNoLimit).toBe(true);
    expect(fieldAt(PRO_SERVERS).allowsNoLimit).toBe(false);
    expect(fieldAt('graceDays').allowsNoLimit).toBe(false);
  });

  it('edits storage in GB and sends bytes', () => {
    expect(cellAt(PLUS_FILES)).toMatchObject({
      text: '10',
      state: 'overridden',
    });
    expect(
      cellAt(PLUS_FILES, draftOf({ [PLUS_FILES]: text('2.5') })).change,
    ).toEqual({ path: PLUS_FILES, value: 2_500_000_000 });
  });

  it('treats a value typed back to the default as following the default again', () => {
    // Plus pins are overridden to 150; the catalog says 500.
    expect(
      cellAt(PLUS_PINS, draftOf({ [PLUS_PINS]: text('500') })),
    ).toMatchObject({
      state: 'pendingReset',
      change: { path: PLUS_PINS, reset: true },
    });
    expect(
      cellAt(PLUS_PINS, draftOf({ [PLUS_PINS]: text('') })).change,
    ).toEqual({ path: PLUS_PINS, reset: true });
    // The same number on a limit that already follows its default changes nothing.
    expect(
      cellAt(PRO_SERVERS, draftOf({ [PRO_SERVERS]: text('3') })),
    ).toMatchObject({ state: 'default', change: null });
  });

  it('stages "No limit" as a value, over an override and over a numeric default alike', () => {
    expect(
      cellAt(PLUS_PINS, draftOf({ [PLUS_PINS]: { kind: 'noLimit' } })).change,
    ).toEqual({ path: PLUS_PINS, value: null });
    // Pro's pins default to the organization maximum (2635068aacc), so "No limit" there is a change too.
    expect(
      cellAt(PRO_PINS, draftOf({ [PRO_PINS]: { kind: 'noLimit' } })).change,
    ).toEqual({ path: PRO_PINS, value: null });
  });

  it('refuses only what the protocol cannot hold, and sends nothing for it', () => {
    expect(
      cellAt(PRO_SESSIONS, draftOf({ [PRO_SESSIONS]: text('0') })),
    ).toMatchObject({ state: 'invalid', change: null });
    expect(
      cellAt(PRO_SESSIONS, draftOf({ [PRO_SESSIONS]: text('1.5') })),
    ).toMatchObject({ state: 'invalid', change: null });
    expect(
      cellAt(PRO_SESSIONS, draftOf({ [PRO_SESSIONS]: text('12 days') })),
    ).toMatchObject({ state: 'invalid', change: null });
    // Zero is a real value where a plan may include none of something.
    expect(
      cellAt(PRO_SERVERS, draftOf({ [PRO_SERVERS]: text('0') })).change,
    ).toEqual({ path: PRO_SERVERS, value: 0 });
    expect(
      cellAt(PRO_SESSIONS, draftOf({ [PRO_SESSIONS]: text('1,000') })).change,
    ).toEqual({ path: PRO_SESSIONS, value: 1000 });
  });

  it('under Reset all sends exactly the limits it counts, so an override without a row stays', () => {
    const hidden = homePlanLimitPath('pro', 'hostedHomesMax');
    const read = homePlansEditorReadFixture({ overrides: { ...OVERRIDES, [hidden]: 2 } });
    expect(read.fields.find((field) => field.path === hidden)?.isOverridden).toBe(true);
    const fields = buildHomePlansFields(read);
    const draft = draftOf(
      { [PRO_SERVERS]: text('5'), [PLUS_PINS]: { kind: 'default' } },
      true,
    );
    const { changes, ...rest } = homePlansChangeInput(fields, draft, 'en');
    expect(rest).toEqual({});
    expect(changes).toHaveLength(4);
    expect(changes).toEqual(expect.arrayContaining([
      { path: PRO_SERVERS, value: 5 },
      { path: PLUS_PINS, reset: true },
      { path: PLUS_FILES, reset: true },
      { path: 'graceDays', reset: true },
    ]));
    // Typing an override's own value back on top of Reset all keeps it.
    expect(
      homePlansChangeInput(fields, draftOf({ [PLUS_PINS]: text('150') }, true), 'en').changes,
    ).not.toContainEqual(expect.objectContaining({ path: PLUS_PINS }));
    const staged = summarizeHomePlansDraft(fields, draft, 'en');
    expect(staged).toMatchObject({
      count: 4,
      resetAllOnly: false,
      invalid: null,
    });
    expect(
      summarizeHomePlansDraft(fields, draftOf({}, true), 'en'),
    ).toMatchObject({ count: 3, resetAllOnly: true });
  });

  it('drops an edit that changes nothing once its field is left, and keeps one that does', () => {
    const untouched = settleHomePlansDraftEntry(
      fields,
      fieldAt(PLUS_PINS),
      draftOf({ [PLUS_PINS]: text('150') }),
      'en',
    );
    expect(untouched.entries).toEqual({});
    const kept = settleHomePlansDraftEntry(
      fields,
      fieldAt(PRO_SESSIONS),
      draftOf({ [PRO_SESSIONS]: text('1000') }),
      'en',
    );
    expect(
      resolveHomePlansCell(fields, fieldAt(PRO_SESSIONS), kept, 'en').change,
    ).toEqual({ path: PRO_SESSIONS, value: 1000 });
    // What cannot be held stays as typed, so the person can fix it.
    const wrong = draftOf({ [PRO_SESSIONS]: text('0') });
    expect(
      settleHomePlansDraftEntry(fields, fieldAt(PRO_SESSIONS), wrong, 'en'),
    ).toBe(wrong);
  });

  it('reviews each plan’s limits that move, and the grace days apart from the plans', () => {
    const review = buildHomePlansReview(
      fields,
      draftOf({
        [PRO_SERVERS]: text('5'),
        graceDays: text('90'),
        [PLUS_PINS]: text('150'),
      }),
      'en',
    );
    expect(review.count).toBe(2);
    expect(
      review.plans.map((plan) => [
        plan.planId,
        plan.lines.map((line) => line.rowId),
      ]),
    ).toEqual([['pro', ['servers']]]);
    expect(review.grace?.rowId).toBe('grace');
    expect(review.input).toEqual({
      changes: [
        { path: 'graceDays', reset: true },
        { path: PRO_SERVERS, value: 5 },
      ],
    });
  });

  it('marks the limits a waiting change will move, and only those', () => {
    const waiting = buildHomePlansFields(
      homePlansEditorReadFixture({
        overrides: OVERRIDES,
        scheduled: {
          effectiveAt: '2099-02-01T00:00:00.000Z',
          overrides: { ...OVERRIDES, [PRO_SERVERS]: 2 },
        },
      }),
    );
    expect(waiting.waiting?.fields.map((field) => field.path)).toEqual([
      PRO_SERVERS,
    ]);
    expect(waiting.waiting?.effectiveAtMs).toBe(Date.UTC(2099, 1, 1));
    expect(fields.waiting).toBeNull();
  });

  it('reads a picked day as 00:00 UTC, and refuses a day that does not exist', () => {
    expect(parseHomePlansDay('2099-02-01')).toBe(Date.UTC(2099, 1, 1));
    expect(parseHomePlansDay('2099-02-31')).toBeNull();
    expect(parseHomePlansDay('1 Feb')).toBeNull();
  });
});
