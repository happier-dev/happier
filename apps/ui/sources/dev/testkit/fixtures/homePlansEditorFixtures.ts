import {
  HomePlansEditorPreviewV1Schema,
  HomePlansEditorReadV1Schema,
  type HomePlansEditorReadV1,
} from '@happier-dev/protocol/home/governance';
import { hasPaidPlanPrices, type PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

/** A plan limit's editor path, as the Home projects it. */
export const homePlanLimitPath = (planId: string, limit: string): string =>
  `plans.${planId}.limits.${limit}`;

type Overrides = Readonly<Record<string, number | null>>;
type Field = HomePlansEditorReadV1['fields'][number];

const subscriberCapKey = 'maxActiveSubscribers' satisfies keyof PlansConfigV1['plans'][number] &
  keyof NonNullable<PlansConfigV1['teams']>;
const planSubscriberCapPath = (planId: string): string => `plans.${planId}.${subscriberCapKey}`;
const teamSubscriberCapPath = `teams.${subscriberCapKey}`;

/** The Home's editor fields for limits, grace days, and caps for plans with paid prices. */
function fieldsFor(catalog: PlansConfigV1, overrides: Overrides): Field[] {
  const field = (path: string, protocolDefault: number | null): Field => {
    const isOverridden = Object.prototype.hasOwnProperty.call(overrides, path);
    return {
      path,
      protocolDefault,
      effectiveValue: isOverridden ? overrides[path]! : protocolDefault,
      isOverridden,
      ...(isOverridden ? { overrideValue: overrides[path]! } : {}),
    };
  };
  return [
    field('graceDays', catalog.graceDays),
    ...catalog.plans.flatMap((plan) => [
      ...(hasPaidPlanPrices(plan.prices)
        ? [field(planSubscriberCapPath(plan.id), plan.maxActiveSubscribers ?? null)]
        : []),
      ...Object.entries(plan.limits)
        .filter(
          ([key, value]) =>
            value !== undefined &&
            key !== 'managedServers' &&
            key !== 'serverMonitors',
        )
        .map(([key, value]) =>
          field(homePlanLimitPath(plan.id, key), value ?? null),
        ),
    ]),
    ...(catalog.teams && hasPaidPlanPrices(catalog.teams.seatPrices)
      ? [field(teamSubscriberCapPath, catalog.teams.maxActiveSubscribers ?? null)]
      : []),
  ];
}

function withOverrides(
  catalog: PlansConfigV1,
  overrides: Overrides,
): PlansConfigV1 {
  const capOverride = (path: string) => {
    const value = overrides[path];
    return value === undefined ? {} : { maxActiveSubscribers: value };
  };
  return {
    ...catalog,
    graceDays: overrides.graceDays ?? catalog.graceDays,
    plans: catalog.plans.map((plan) => ({
      ...plan,
      ...(hasPaidPlanPrices(plan.prices) ? capOverride(planSubscriberCapPath(plan.id)) : {}),
      limits: Object.fromEntries(
        Object.entries(plan.limits).map(([key, value]) => {
          const path = homePlanLimitPath(plan.id, key);
          return [
            key,
            Object.prototype.hasOwnProperty.call(overrides, path)
              ? overrides[path]
              : value,
          ];
        }),
      ) as typeof plan.limits,
    })),
    ...(catalog.teams && hasPaidPlanPrices(catalog.teams.seatPrices)
      ? { teams: { ...catalog.teams, ...capOverride(teamSubscriberCapPath) } }
      : {}),
  };
}

/**
 * What `home.plans.editor.read` answers for a Home on the Happier Cloud catalog: its overrides by path, and a change
 * waiting for its date (whole override set, as the Home stores it). Checked against the protocol schema.
 */
export function homePlansEditorReadFixture(
  options: Readonly<{
    revision?: number;
    overrides?: Overrides;
    scheduled?: Readonly<{ effectiveAt: string; overrides: Overrides }>;
  }> = {},
): HomePlansEditorReadV1 {
  const catalog = HAPPIER_CLOUD_PLANS_CONFIG_V1 as PlansConfigV1;
  const overrides = options.overrides ?? {};
  return HomePlansEditorReadV1Schema.parse({
    revision: options.revision ?? 7,
    catalog,
    effective: withOverrides(catalog, overrides),
    fields: fieldsFor(catalog, overrides),
    scheduled: options.scheduled
      ? {
          effectiveAt: options.scheduled.effectiveAt,
          fields: fieldsFor(catalog, options.scheduled.overrides),
        }
      : null,
  });
}

/** What `home.plans.editor.preview` answers once it has counted who a change reaches. */
export function homePlansEditorPreviewFixture(
  impact:
    | Readonly<{
        affectedAccounts: number;
        graceChanged?: boolean;
        plans: readonly Readonly<{
          planId: string;
          changedLimits: readonly string[];
          affectedAccounts: number;
          affectedTeams: number;
        }>[];
        alwaysOn?: Readonly<{
          enrolled: number;
          serversOver: number;
          configured: number;
          monitorsOver: number;
        }>;
      }>
    | 'unavailable'
    | 'invalid',
) {
  return HomePlansEditorPreviewV1Schema.parse({
    candidate: HAPPIER_CLOUD_PLANS_CONFIG_V1,
    impact:
      typeof impact === 'string'
        ? { status: impact }
        : {
            status: 'ok',
            affectedAccounts: impact.affectedAccounts,
            graceChanged: impact.graceChanged ?? false,
            plans: impact.plans,
            alwaysOn: {
              managedServers: {
                enrolled: impact.alwaysOn?.enrolled ?? 0,
                overLimit: impact.alwaysOn?.serversOver ?? 0,
              },
              serverMonitors: {
                configured: impact.alwaysOn?.configured ?? 0,
                overLimit: impact.alwaysOn?.monitorsOver ?? 0,
              },
            },
          },
  });
}
