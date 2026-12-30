import {
  MACHINE_RETENTION_CATEGORIES_V1,
  type MachineRetentionCategoryV1,
  type MachineRetentionDefaultsV1,
  type MachineRetentionPolicyV1,
} from '@happier-dev/protocol/account/settings/machineRetentionDefaultsV1';
import { DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1, isMachineRetainedWakeEligibleV1, resolveHomeMadeMachineRetentionV1, resolveMachineRetentionNativeIntentV1, supportedMachineRetentionEffectsV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { HOSTED_SANDBOX_DELETE_AFTER_MS, isManagedHomeOwnedControlV1, type ManagedMachineV1, type RetentionV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { resolveProviderDeletionNoticeV1, type RetentionCapabilitiesV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { describeRetention as describeSharedRetention, formatRetentionDuration as formatSharedRetentionDuration,
  type ManagedDurationLabels } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';

import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { formatCalendarDate } from '@/utils/datetime/cachedIntlFormatters';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { type ProviderPrice } from './managedMachineDisplay';
import { formatPriceUnit, formatProviderAmount } from '@/components/ui/presentation/providerCostPresentation';
import { keepHyphenatedNameTogether } from '@/utils/sessions/machineDisplayNames';
import { managedMachineSandboxController } from './hostMachineSandboxes';

/**
 * Words and choices for the one Keep it / wake control (plans 51/52). Policy resolution stays in the
 * Protocol resolver; this module only names a policy and lists the choices a person can pick.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The idle durations the When unused field offers, around D21's one-hour default. */
const UNUSED_DURATIONS_MS: readonly number[] = [
  30 * MINUTE_MS,
  HOUR_MS,
  2 * HOUR_MS,
  4 * HOUR_MS,
  8 * HOUR_MS,
  DAY_MS,
];

export type RetentionEffect = 'stop' | 'delete';

export function describeRetainedWorkspaceComputer(
  machine: Pick<ManagedMachineV1, 'controller' | 'acquisitionMode'>,
  retention: RetentionCapabilitiesV1 | undefined,
  readComputerName: (id: string) => string | null | undefined,
): string | undefined {
  // A Session's files are copied inside its sandbox and go with it.
  if (retention?.deleteKeepsWorkspace !== true || !machine.controller || managedMachineSandboxController(machine)) return undefined;
  const name = readComputerName(machine.controller.machineId);
  return name ? keepHyphenatedNameTogether(name) : t('managedMachines.receipt.managingComputer');
}

export function managedControlRetentionIntents(machine: ManagedMachineV1, capabilities: RetentionCapabilitiesV1 | undefined) {
  const intents = capabilities?.supportedIntents ?? [];
  return machine.workspaceAttachment ? intents.filter(intent => intent !== 'delete' && intent !== 'rebuild') : intents;
}

/**
 * Whether a computer is left to its person: no machine of theirs manages it and their Home doesn't look after it. Its
 * own Happier can stop it, but nobody deletes it, and only one of the person's devices starts it again, for a message.
 * One that can only end is ended by its provider.
 */
export function isLeftToItsPerson(input: Readonly<{ managed: boolean; homeLooksAfter: boolean; finiteOnly?: boolean }>): boolean {
  return !input.managed && !input.homeLooksAfter && input.finiteOnly !== true;
}

export function isManagedMachineLeftToItsPerson(machine: ManagedMachineV1, finiteOnly: boolean | undefined): boolean {
  return isLeftToItsPerson({ managed: machine.controller !== undefined, finiteOnly,
    homeLooksAfter: isManagedHomeOwnedControlV1(machine, MANAGED_DELETE_ACTION_ID_V1, {}) });
}

/** The effects a rule may offer: what the provider can do, without a Delete that nobody would carry out. */
export function offeredRetentionEffects(
  supportedIntents: Parameters<typeof supportedMachineRetentionEffectsV1>[0], leftToItsPerson: boolean,
): readonly RetentionEffect[] {
  return supportedMachineRetentionEffectsV1(supportedIntents).filter(effect => effect !== 'delete' || !leftToItsPerson);
}

export type WorkflowRunEndEffect = NonNullable<ManagedMachinePresetV1['workflowRunEndEffect']>;

/**
 * What may happen to a Run's own computer once the Run ends, the usual one first. The Home or the machine that made it
 * carries it out, so only the provider decides: one that can't stop it doesn't offer that. The Home's own can do both.
 */
export function offeredWorkflowRunEndEffects(
  provider: 'home' | Parameters<typeof supportedMachineRetentionEffectsV1>[0],
): readonly WorkflowRunEndEffect[] {
  const supported = provider === 'home' ? ['delete', 'stop'] : supportedMachineRetentionEffectsV1(provider);
  return [...(['delete', 'stop'] as const).filter(effect => supported.includes(effect)), 'keep'];
}

/** A saved rule of deleting that nobody carries out. */
export function isDeleteNobodyCarriesOut(retention: RetentionV1 | undefined, leftToItsPerson: boolean | undefined): boolean {
  return leftToItsPerson === true && retention !== undefined && retention.kind !== 'until-delete' && retention.effect === 'delete';
}

/**
 * The person's defaults for a computer that neither a machine of theirs nor their Home looks after. Its own Happier can
 * stop it, but nobody deletes it, so no default of deleting is taken over, and one that can't be stopped stays.
 */
export function withoutDeleteDefaults(
  defaults: MachineRetentionDefaultsV1 | undefined,
  supportedIntents: Parameters<typeof resolveMachineRetentionNativeIntentV1>[1],
): MachineRetentionDefaultsV1 {
  const stops = resolveMachineRetentionNativeIntentV1('stop', supportedIntents) !== null;
  return { v: 1, ...Object.fromEntries(MACHINE_RETENTION_CATEGORIES_V1.flatMap(category => {
    const policy = stops ? defaults?.[category] : { retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false };
    return policy && !('effect' in policy.retention && policy.retention.effect === 'delete') ? [[category, policy]] : [];
  })) };
}

/**
 * How a provider parks a machine for the Stop effect: its native Stop, or its native Suspend when that is
 * the only way it parks (the Protocol resolver decides). The words follow what will really happen.
 */
export type RetentionParking = 'stop' | 'suspend';

export function retentionParking(supportedIntents: Parameters<typeof resolveMachineRetentionNativeIntentV1>[1]): RetentionParking {
  return resolveMachineRetentionNativeIntentV1('stop', supportedIntents) === 'suspend' ? 'suspend' : 'stop';
}

function durationLabels(): ManagedDurationLabels {
  return { days: count => t('managedRetention.days', { count }), hours: count => t('managedRetention.hours', { count }),
    minutes: count => t('managedRetention.minutes', { count }) };
}

export function formatRetentionDuration(ms: number): string {
  return formatSharedRetentionDuration(ms, durationLabels());
}

/**
 * How long the files stay once this computer stops; with `stoppedAt`, the day they go when it stops then (beside Stop,
 * which is now). A computer the Home pays for follows the Home's rule alone, also at a
 * provider that would delete them earlier (the Home starts it for a moment before that); once it stopped, its state row
 * has the date. A provider's own rule is for a person's own account there.
 */
export function describeStopDeletion(retentionCapabilities: RetentionCapabilitiesV1 | undefined,
  homePaid?: Readonly<{ deleteAt: number | null | undefined }>, stoppedAt?: number): string | undefined {
  const describeRule = (afterMs: number) => stoppedAt === undefined
    ? t('cloudComputers.keptAfterStop', { days: afterMs / DAY_MS })
    : t('cloudComputers.filesDeletedIfStoppedNow', { date: formatCalendarDate(stoppedAt + afterMs).replace(/ /g, '\u00a0') });
  if (homePaid) return homePaid.deleteAt == null ? describeRule(HOSTED_SANDBOX_DELETE_AFTER_MS) : undefined;
  const notice = resolveProviderDeletionNoticeV1({ retentionCapabilities });
  if (!notice) return undefined;
  return notice.at === undefined
    ? describeRule(notice.rule.afterMs)
    : t('cloudComputers.filesDeletedOn', { date: formatAsOfTime(notice.at) });
}

export function describeRetention(
  retention: RetentionV1,
  formatTime: (at: number) => string = formatAsOfTime,
  parking: RetentionParking = 'stop',
  machineName?: string,
): string {
  return describeSharedRetention(retention, { formatTime, parking, durationLabels: durationLabels(), labels: {
    untilDelete: t('managedRetention.untilDelete'),
    whenIdle: intent => machineName !== undefined && intent !== 'suspend'
      ? t(intent === 'delete' ? 'managedRetention.scopeRuleDeleteIdle' : 'managedRetention.scopeRuleStopIdle', { name: machineName })
      : joinHappierFacts(t(`actionPresentation.options.${intent}`), t('actionPresentation.options.afterIdle')),
    deleteAfterUnused: duration => t('managedRetention.deleteAfterUnused', { duration }),
    stopAfterUnused: duration => t('managedRetention.stopAfterUnused', { duration }),
    suspendAfterUnused: duration => t('managedRetention.suspendAfterUnused', { duration }),
    deleteAt: time => t('managedRetention.deleteAt', { time }), stopAt: time => t('managedRetention.stopAt', { time }),
    suspendAt: time => t('managedRetention.suspendAt', { time }),
  } });
}
/**
 * What a schedule's computers follow: the saved preset alone, since a schedule keeps no rule of its own. A preset is
 * reusable, so its rule never names a date.
 */
export function describeScheduledPresetRule(
  preset: Readonly<{ retention?: Exclude<RetentionV1, { kind: 'deadline' }> | null; stopWhenQuiet?: boolean | null }>,
  supportedIntents: Parameters<typeof retentionParking>[0] | undefined,
): string {
  const retention = resolveHomeMadeMachineRetentionV1(preset.retention ?? undefined, preset.stopWhenQuiet);
  if (retention.kind !== 'unused') return t('managedOneOff.presetRuleKeeps');
  const duration = { duration: formatRetentionDuration(retention.afterMs) };
  if (retention.effect === 'delete') return t('managedOneOff.presetRuleDeletes', duration);
  return supportedIntents && retentionParking(supportedIntents) === 'suspend'
    ? t('managedOneOff.presetRuleSuspends', duration) : t('managedOneOff.presetRuleStops', duration);
}

/** stoppedBilling describes compute. Retained storage can still bill independently of that fact. */
export type RetentionConsequenceFacts = Readonly<{
  location: 'local' | 'cloud' | 'unknown';
  stoppedBilling: 'billed' | 'not-billed' | 'unknown';
  /** The provider's display name ("Hetzner"). */
  provider: string;
  /** How it parks for Stop; a suspend keeps the machine's state. */
  parking?: RetentionParking;
  /** The resource kind ("Sandbox"), for "Cua pauses this sandbox". */
  kind?: string;
  /** What the provider bills for storage it keeps while stopped; said as a short rate, never its label. */
  storageCharges?: readonly ProviderPrice[];
  /** {@link isLeftToItsPerson}: a Delete rule is said as what really happens. */
  leftToItsPerson?: boolean;
  /** The computer that keeps the workspace after Delete, when the provider keeps it. */
  workspaceComputer?: string;
}>;

/**
 * The stopped storage rate as a short value ("$0.08 per GB-month"): the provider's labels are prose for its own
 * pricing page, not a receipt. Several charges in one unit read as "from" the lowest; otherwise the first.
 */
export function describeStoppedStorageRate(charges: readonly ProviderPrice[] | undefined): string | null {
  const first = charges?.[0];
  if (!first) return null;
  const say = (price: ProviderPrice) => `${formatProviderAmount(price)} ${formatPriceUnit(price.unit)}`;
  if (!charges.every(price => price.unit === first.unit && price.currency === first.currency)) return say(first);
  const lowest = charges.reduce((low, price) => Number(price.amount) < Number(low.amount) ? price : low, first);
  return charges.some(price => Number(price.amount) !== Number(lowest.amount))
    ? t('managedRetention.storageFrom', { rate: say(lowest) }) : say(lowest);
}

/**
 * What the chosen Keep rule means for the machine and its bill, said once under the choices. The
 * choice's own label is already on screen, so this never repeats it (copy: one message per state).
 */
export function describeRetentionConsequence(
  retention: RetentionV1,
  facts: RetentionConsequenceFacts,
  formatTime: (at: number) => string = formatAsOfTime,
): string {
  const billed = facts.location !== 'local';
  if (retention.kind === 'until-delete')
    return billed && facts.stoppedBilling !== 'unknown'
      ? t('managedRetention.consequence.untilDeleteBilled')
      : t('managedRetention.consequence.untilDelete');
  if (isDeleteNobodyCarriesOut(retention, facts.leftToItsPerson))
    return `${t('managedOneOff.neverDeletedForYou')} ${describeRetentionConsequence({ kind: 'until-delete' }, facts)}`;
  if (retention.effect === 'delete') {
    if (retention.kind === 'unused') {
      const when = { duration: formatRetentionDuration(retention.afterMs) };
      if (facts.workspaceComputer)
        return t('managedRetention.consequence.deleteKeepsWorkspace', { ...when, computer: facts.workspaceComputer });
      return billed
        ? t('managedRetention.consequence.deleteBilled', when)
        : t('managedRetention.consequence.delete', when);
    }
    const when = { time: formatTime(retention.at) };
    if (facts.workspaceComputer)
      return t('managedRetention.consequence.deleteAtKeepsWorkspace', { ...when, computer: facts.workspaceComputer });
    return billed
      ? t('managedRetention.consequence.deleteAtBilled', when)
      : t('managedRetention.consequence.deleteAt', when);
  }
  if (facts.parking === 'suspend')
    return t('managedRetention.consequence.suspend', { provider: facts.provider, kind: facts.kind ?? t('common.machine') });
  if (facts.location === 'local')
    return t('managedRetention.categoryHelp.local');
  switch (facts.stoppedBilling) {
    case 'billed':
      return t('managedRetention.consequence.stopBilled', {
        provider: facts.provider,
      });
    case 'not-billed': {
      // The one statement of the stopped cost: with its storage rate when the provider declares one.
      const rate = describeStoppedStorageRate(facts.storageCharges);
      return rate
        ? t('managedRetention.consequence.stopNotBilledStorage', { provider: facts.provider, rate })
        : t('managedRetention.consequence.stopNotBilled', { provider: facts.provider });
    }
    case 'unknown':
      return t('managedRetention.consequence.stopUnknown', {
        provider: facts.provider,
      });
  }
}

/**
 * What a creation's end choice (Keep, Stop or Delete when its Session is archived or its task finishes) means for
 * the bill, beside the choice (T3 R3). Keep and Stop are the same consequences the retention rule says; Delete
 * happens at that end, so it says "then" rather than a duration. Amounts appear only when the provider declares them.
 */
export function describeArchiveChoiceConsequence(choice: 'keep' | 'stop' | 'delete', facts: RetentionConsequenceFacts): string {
  if (choice === 'delete')
    return facts.location === 'local' ? t('managedRetention.consequence.deleteOnEnd') : t('managedRetention.consequence.deleteOnEndBilled');
  return describeRetentionConsequence(choice === 'keep' ? { kind: 'until-delete' }
    : { kind: 'unused', afterMs: DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1, effect: 'stop' }, facts);
}

/**
 * Whether Keep it offers "Start it for new messages and runs" beside this rule (58d §D4): only beside a rule
 * that stops the machine. Always on never stops, and a deleted machine has nothing to start; the stored
 * wake choice is kept either way, so changing the rule back shows it as it was.
 */
export function keepOffersWake(retention: RetentionV1): boolean {
  return retention.kind !== 'until-delete' && isMachineRetainedWakeEligibleV1(retention);
}

/** The wake switch's words. A scheduled Run may find none of the person's devices on, so then it promises only messages. */
export function retentionWakeLabel(leftToItsPerson: boolean | undefined): string {
  return t(leftToItsPerson ? 'managedRetention.wakeFromYourDevices' : 'managedRetention.wake');
}

/**
 * What Always on and a start cost, in the provider's own rates (lab af-config K): its published monthly
 * rate when it has one, else its running rate. An hourly rate is never multiplied into a month.
 */
export function describeKeepCosts(prices: readonly ProviderPrice[] | undefined): Readonly<{ alwaysOn?: string; starting?: string }> {
  const running = prices?.[0];
  if (!running) return {};
  const rate = `${formatProviderAmount(running)} ${formatPriceUnit(running.unit)}`;
  // The same line item's monthly rate (a storage charge's month is not the machine's).
  const monthly = prices.find(price => price.unit === 'month' && JSON.stringify(price.label) === JSON.stringify(running.label));
  return {
    alwaysOn: monthly && monthly !== running ? t('managedRetention.aboutMonthly', { amount: formatProviderAmount(monthly) }) : rate,
    starting: t('managedRetention.startingBills', { price: rate }),
  };
}

/** The one-line summary a closed row shows: "Stop after 1 h unused · wakes". */
export function describeRetentionPolicy(
  policy: MachineRetentionPolicyV1,
): string {
  const label = describeRetention(policy.retention);
  return keepOffersWake(policy.retention) && policy.wakeOnAcceptedMessage
    ? joinHappierFacts(label, t('managedRetention.wakes'))
    : label;
}

/** "Stop after 1 h unused · wake on", for the Default: line under an override. */
export function describeDefaultPolicy(
  policy: MachineRetentionPolicyV1,
): string {
  const label = describeRetention(policy.retention);
  if (!keepOffersWake(policy.retention)) return label;
  return joinHappierFacts(label, policy.wakeOnAcceptedMessage ? t('managedRetention.wakeOn') : t('managedRetention.wakeOff'));
}

export type RetentionChoice = Readonly<{
  id: string;
  retention: RetentionV1;
  title: string;
}>;

export function retentionChoiceId(retention: RetentionV1): string {
  switch (retention.kind) {
    case 'until-delete':
      return 'until-delete';
    case 'unused':
      return `unused:${retention.effect}:${retention.afterMs}`;
    case 'deadline':
      return `deadline:${retention.effect}:${retention.at}`;
  }
}

/**
 * The When unused field's choices: Until I delete it, then each supported effect at each offered
 * duration. A current value outside the list (a preset's 90 minutes, a reviewed deadline) stays
 * selectable so opening the field never changes it.
 */
export function buildRetentionChoices(
  input: Readonly<{
    current: RetentionV1;
    effects?: readonly RetentionEffect[];
    finiteOnly?: boolean;
    parking?: RetentionParking;
  }>,
): readonly RetentionChoice[] {
  const effects = input.finiteOnly
    ? (['delete'] as const)
    : (input.effects ?? ['stop', 'delete']);
  const retentions: RetentionV1[] = input.finiteOnly
    ? []
    : [{ kind: 'until-delete' }];
  for (const effect of effects) {
    for (const afterMs of UNUSED_DURATIONS_MS)
      retentions.push({ kind: 'unused', afterMs, effect });
  }
  const currentId = retentionChoiceId(input.current);
  if (
    !retentions.some(
      (retention) => retentionChoiceId(retention) === currentId,
    ) &&
    (!input.finiteOnly ||
      (input.current.kind !== 'until-delete' &&
        input.current.effect === 'delete'))
  )
    retentions.push(input.current);
  return retentions.map((retention) => ({
    id: retentionChoiceId(retention),
    retention,
    title: describeRetention(retention, undefined, input.parking),
  }));
}

/** Finite resources end; the fact is never presented as a retained Stop or same-resource wake. */
export function describeFiniteRetention(retention: RetentionV1): string {
  if (retention.kind === 'unused')
    return t('managedRetention.endsAfterUnused', {
      duration: formatRetentionDuration(retention.afterMs),
    });
  if (retention.kind === 'deadline')
    return t('managedRetention.endsAt', { time: formatAsOfTime(retention.at) });
  return t('managedMachines.options.unavailable');
}

/**
 * The three choices the configurator and receipt offer as radios: Until I delete it, Stop and Delete
 * after the current idle duration (D21's hour unless the policy chose another). A saved rule that isn't
 * offered stays in view, so the page never shows no rule at all.
 */
export function buildRetentionKindChoices(
  input: Readonly<{
    current: RetentionV1;
    effects?: readonly RetentionEffect[];
    parking?: RetentionParking;
  }>,
): readonly RetentionChoice[] {
  const effects = input.effects ?? ['stop', 'delete'];
  const afterMs =
    input.current.kind === 'unused'
      ? input.current.afterMs
      : DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1;
  const retentions: RetentionV1[] = [
    { kind: 'until-delete' },
    ...effects.map((effect): RetentionV1 => ({
      kind: 'unused',
      afterMs,
      effect,
    })),
  ];
  if (input.current.kind === 'deadline' || input.current.kind === 'unused' && !effects.includes(input.current.effect))
    retentions.push(input.current);
  return retentions.map((retention) => ({
    id: retentionChoiceId(retention),
    retention,
    title: describeRetention(retention, undefined, input.parking),
  }));
}

/** The translation-key segment for a billing category (`local`, `runningOnly`, …). */
export function retentionCategoryKey(
  category: MachineRetentionCategoryV1,
): 'local' | 'runningOnly' | 'stoppedBilled' | 'unknown' {
  switch (category) {
    case 'local':
      return 'local';
    case 'running-only':
      return 'runningOnly';
    case 'stopped-billed':
      return 'stoppedBilled';
    case 'unknown':
      return 'unknown';
  }
}

export function retentionCategoryTitle(
  category: MachineRetentionCategoryV1,
): string {
  switch (category) {
    case 'local':
      return t('settingsMachines.localVirtualMachines');
    case 'running-only':
      return t('settingsMachines.runningOnly');
    case 'stopped-billed':
      return t('settingsMachines.stoppedBilled');
    case 'unknown':
      return t('settingsMachines.billingUnknown');
  }
}

export function retentionCategoryHelp(
  category: MachineRetentionCategoryV1,
): string {
  return t(`managedRetention.categoryHelp.${retentionCategoryKey(category)}`);
}
