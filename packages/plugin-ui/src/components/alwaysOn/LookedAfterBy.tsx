import { useMemo, useState, type ReactElement, type ReactNode } from 'react';

import { HappierMetadata } from '../../presentation/content/Foundation.js';
import { HappierDecisionBlock } from '../../presentation/form/DecisionBlock.js';
import { HappierRadioChoiceList, type HappierRadioChoiceOption } from '../../presentation/form/RadioChoiceList.js';
import { Field } from '../Form.js';
import { PluginUiIconGlyph, type IconName } from '../Icon.js';
import { HAPPIER_FIELD_BOX_GEOMETRY } from '../../presentation/form/fieldBoxMetrics.js';
import { LeaderGlyph } from './LeaderGlyph.js';
import { Dropdown, type MenuGroup } from '../Overlay.js';
import { HappierFieldReadOnlyContext } from '../../presentation/form/fieldReadOnly.js';
import { OverlayFieldTriggerContext } from '../overlayFieldTrigger.js';
import {
  usePluginTheme,
  usePluginTranslation,
  type PluginTranslate,
} from '../PluginUiProvider.js';
import { useAlwaysOnPriceUnit } from './AlwaysOnPlacementChoice.js';
import type { AlwaysOnOffer } from './alwaysOnOffer.js';

const K = 'happier.plugin-ui.alwaysOn.lookedAfterBy';

/** Who looks after a server: one of the person's own machines, or the active Home (Always-On). */
export type LookedAfterByChoice =
  | Readonly<{ kind: 'machine'; machineId: string }>
  | Readonly<{ kind: 'home' }>;

export type LookedAfterByMachine = Readonly<{
  id: string;
  name: string;
  online: boolean;
  /** The machine's kind glyph from the consumer's machine owner (a laptop, a server); a laptop when not given. */
  glyph?: IconName;
}>;

/**
 * What the caretaker looks after, which picks the words its rows say: Deploy's `server` (start, stop, check and
 * watch it) or a one-off machine (`oneOffMachine`: create and wake it). A one-off machine takes no managed-server slot,
 * so the Home's row shows no "Uses N of M" and no add-on price; only a missing plan is priced. A platform deploy
 * (`platformDeploy`: who sends deploys to Vercel, Railway or Cloudflare) needs neither a slot nor a plan, so nothing is priced.
 */
export type LookedAfterByPurpose = 'server' | 'oneOffMachine' | 'platformDeploy';

export type LookedAfterByOption = Readonly<{
  id: string;
  choice: LookedAfterByChoice;
  label: string;
  /** What this caretaker can do for the server, and nothing the server does not allow. */
  description: string;
  glyph: IconName;
  /** What choosing it costs, at the menu row's end: "Free", the Home's plan price, or the add-on price. */
  price: string | null;
  /**
   * The fact the closed field keeps beside the chosen name ("Free", "Uses 2 of 3"); a row without a price shows it
   * quietly in the menu too. Prices of a plan or add-on stay in the menu.
   */
  fieldFact: string | null;
}>;

export function lookedAfterByChoiceId(choice: LookedAfterByChoice): string {
  return choice.kind === 'home' ? 'home' : `machine:${choice.machineId}`;
}

/**
 * The choices and their words, decided once for the field, its menu and the machine page.
 * `canControlPower` is the server's own capability (a provider-backed machine can be started and rebooted); without it
 * no caretaker promises a start or reboot.
 */
export function resolveLookedAfterByOptions(
  input: Readonly<{
    offer: AlwaysOnOffer;
    machines: readonly LookedAfterByMachine[];
    canControlPower: boolean;
    /** The server is already looked after by the Home, so choosing the Home adds nothing to the count. */
    alreadyLookedAfterByHome?: boolean;
    purpose?: LookedAfterByPurpose;
    unit: string;
    t: PluginTranslate;
  }>,
): LookedAfterByOption[] {
  const { offer, t } = input;
  const hosted = offer.kind === 'hosted' ? offer : null;
  const oneOff = input.purpose === 'oneOffMachine';
  const deploy = input.purpose === 'platformDeploy';
  // A machine costs nothing extra, so its row shows no price at all: only a priced choice (the Home's plan or add-on)
  // names one (owner ruling 2026-12-04).
  const options: LookedAfterByOption[] = input.machines.map((machine) => ({
    id: lookedAfterByChoiceId({ kind: 'machine', machineId: machine.id }),
    choice: { kind: 'machine', machineId: machine.id },
    label: machine.name,
    description: deploy
      ? machine.online
        ? t(`${K}.deploy.machine`, 'Deploys while it is online')
        : t(`${K}.deploy.machine.offline`, 'Offline · deploys wait for it')
      : oneOff
      ? machine.online
        ? t(`${K}.oneOff.machine`, 'Creates and wakes it while {machine} is online', { machine: machine.name })
        : t(`${K}.oneOff.machine.offline`, 'Offline · creates it once {machine} is back', { machine: machine.name })
      : !machine.online
        ? t(`${K}.machine.offline`, 'Offline · checks wait for it')
        : input.canControlPower
          ? t(
              `${K}.machine.power`,
              'Starts, stops and checks it while it is online',
            )
          : t(`${K}.machine.checks`, 'Checks it while it is online'),
    glyph: machine.glyph ?? 'laptop',
    price: null,
    fieldFact: null,
  }));
  if (offer.kind === 'unavailable') return options;
  let homeUses: string | null = null;
  const homePrice = (() => {
    if (!hosted || deploy) return null;
    if (hosted.status === 'available') {
      if (!hosted.price) return null;
      return hosted.planName
        ? t(`${K}.home.withPlan`, '{price}{unit} with {plan}', {
            price: hosted.price.amount,
            unit: input.unit,
            plan: hosted.planName,
          })
        : `${hosted.price.amount}${input.unit}`;
    }
    if (oneOff) return null;
    const uses =
      (hosted.activeManagedServers ?? 0) +
      (input.alreadyLookedAfterByHome ? 0 : 1);
    if (uses <= hosted.managedServerCapacity) {
      homeUses = t(`${K}.home.uses`, 'Uses {count} of {capacity}', {
        count: uses,
        capacity: hosted.managedServerCapacity,
      });
      return null;
    }
    return hosted.extraServerPrice
      ? `+${hosted.extraServerPrice.amount}${input.unit}`
      : null;
  })();
  options.push({
    id: lookedAfterByChoiceId({ kind: 'home' }),
    choice: { kind: 'home' },
    label: offer.homeName,
    description: deploy
      ? t(`${K}.deploy.home`, 'Always-On deploys around the clock, even when your devices are off')
      : oneOff
      ? offer.kind === 'selfHosted'
        ? t(`${K}.oneOff.selfHostedHome`, 'Your Home creates and wakes it, even when your devices are off')
        : t(`${K}.oneOff.home`, 'Creates and wakes it around the clock, even when your devices are off')
      : input.canControlPower
      ? t(
          `${K}.home.power`,
          'Starts, reboots and watches it around the clock, even when your devices are off',
        )
      : t(`${K}.home.watches`, 'Watches it around the clock and alerts you'),
    glyph: 'cloud',
    price: homePrice,
    fieldFact: homeUses,
  });
  return options;
}

export type LookedAfterByFieldProps = Readonly<{
  offer: AlwaysOnOffer;
  machines: readonly LookedAfterByMachine[];
  canControlPower: boolean;
  /** Null until the person chooses: the field then reads "Choose…". */
  value: LookedAfterByChoice | null;
  onChange: (choice: LookedAfterByChoice) => void;
  alreadyLookedAfterByHome?: boolean;
  disabled?: boolean;
  /** The caretaker shows at full ink and does not open (a saved draft's Setup while its ask is open, R4-2). */
  readOnly?: boolean;
  testID?: string;
  label?: string;
  purpose?: LookedAfterByPurpose;
}>;

/**
 * "Looked after by" (or the consumer's `label`, the one-off machine flow's "Managed from"): the field box naming the chosen caretaker, opening the shared menu with the person's machines
 * under "One of your machines", then the Home. Each row says what that caretaker does and what it costs.
 */
export function LookedAfterByField(
  props: LookedAfterByFieldProps,
): ReactElement {
  const t = usePluginTranslation();
  const unit = useAlwaysOnPriceUnit();
  const [open, setOpen] = useState(false);
  const options = useMemo(
    () => resolveLookedAfterByOptions({
      offer: props.offer,
      machines: props.machines,
      canControlPower: props.canControlPower,
      unit,
      t,
      ...(props.alreadyLookedAfterByHome === undefined
        ? {}
        : { alreadyLookedAfterByHome: props.alreadyLookedAfterByHome }),
      ...(props.purpose === undefined ? {} : { purpose: props.purpose }),
    }),
    [props.offer, props.machines, props.canControlPower, unit, t, props.alreadyLookedAfterByHome, props.purpose],
  );
  const selectedId = props.value === null ? null : lookedAfterByChoiceId(props.value);
  const chosen = useMemo(() => options.find((option) => option.id === selectedId) ?? null, [options, selectedId]);
  const label = props.label ?? t(`${K}.label`, 'Looked after by');
  const groups = useMemo<MenuGroup[]>(() => {
    const item = (option: LookedAfterByOption, radioGroupId: string) => ({
      id: option.id,
      label: option.label,
      subtitle: option.description,
      icon: option.glyph,
      kind: 'radio' as const,
      radioGroupId,
      ...(option.price ? { price: option.price } : option.fieldFact ? { meta: option.fieldFact } : {}),
    });
    const machineOptions = options.filter(
      (option) => option.choice.kind === 'machine',
    );
    const homeOptions = options.filter((option) => option.choice.kind === 'home');
    return [
      ...(machineOptions.length
        ? [
            {
              id: 'machines',
              accessibilityLabel: t(
                `${K}.group.machines`,
                'One of your machines',
              ),
              // The person's machines are a kind of choice and say so; the Home names itself in its one row.
              showLabel: true,
              items: machineOptions.map((option) => item(option, 'machines')),
            },
          ]
        : []),
      ...(homeOptions.length
        ? [
            {
              id: 'home',
              accessibilityLabel: homeOptions[0]!.label,
              items: homeOptions.map((option) => item(option, 'home')),
            },
          ]
        : []),
    ];
  }, [options, t]);
  // The closed field names the caretaker with its mark, and keeps its one fact quietly before the chevron.
  const reading = chosen ? chosen.label : null;
  const placeholder = t('happier.plugin-ui.select.choose', 'Choose…');
  const chosenGlyph = chosen?.glyph ?? null;
  const chosenFieldFact = chosen?.fieldFact ?? null;
  const triggerContextValue = useMemo(
    () => ({
      value: reading,
      placeholder,
      ...(chosenGlyph ? { leading: <PluginUiIconGlyph name={chosenGlyph} size={HAPPIER_FIELD_BOX_GEOMETRY.leadingGlyphPx} tone="neutral" /> } : {}),
      fact: chosenFieldFact ? { text: chosenFieldFact } : null,
      // Every caretaker row says what it does below its name, so the menu opens at the width that reads it.
      menuWidth: 'content' as const,
    }),
    [reading, placeholder, chosenGlyph, chosenFieldFact],
  );
  return (
    <Field label={label}>
      <OverlayFieldTriggerContext.Provider value={triggerContextValue}>
        <HappierFieldReadOnlyContext.Provider value={props.readOnly === true}>
          <Dropdown
            open={open}
            onOpenChange={setOpen}
            trigger={reading ?? label}
            triggerAppearance="control"
            triggerAccessibilityLabel={
              chosen
                ? `${label}: ${chosen.fieldFact ? `${chosen.label} · ${chosen.fieldFact}` : chosen.label}`
                : label
            }
            {...(props.disabled ? { disabled: true } : {})}
            testID={props.testID ?? 'looked-after-by'}
            groups={groups}
            radioGroups={groups.map((group) => ({
              id: group.id,
              accessibilityLabel: group.accessibilityLabel,
              selectedId: group.items.some((entry) => entry.id === selectedId)
                ? selectedId
                : null,
            }))}
            onSelect={(id) => {
              const option = options.find((candidate) => candidate.id === id);
              if (option) props.onChange(option.choice);
            }}
          />
        </HappierFieldReadOnlyContext.Provider>
      </OverlayFieldTriggerContext.Provider>
    </Field>
  );
}

export type LookedAfterByChoiceRowsProps = Readonly<{
  offer: AlwaysOnOffer;
  machines: readonly LookedAfterByMachine[];
  canControlPower: boolean;
  value: LookedAfterByChoice;
  onChange: (choice: LookedAfterByChoice) => void;
  alreadyLookedAfterByHome?: boolean;
  /** What the Home's row opens in place once chosen: the token it keeps, what it costs. */
  homeDetail?: ReactNode;
  accessibilityLabel: string;
  disabled?: boolean;
  testID?: string;
}>;

/**
 * "Who looks after it" on a page about the server (lab f-f5): the same caretakers and words as the field, as choice rows
 * that stay visible. A row keeps only its quiet fact ("Uses 2 of 3"); what choosing the Home costs is said once, in the
 * follow-up the chosen row opens, never as a price on the row.
 */
export function LookedAfterByChoiceRows(
  props: LookedAfterByChoiceRowsProps,
): ReactElement | null {
  const theme = usePluginTheme();
  const t = usePluginTranslation();
  const unit = useAlwaysOnPriceUnit();
  const options = resolveLookedAfterByOptions({
    offer: props.offer,
    machines: props.machines,
    canControlPower: props.canControlPower,
    unit,
    t,
    ...(props.alreadyLookedAfterByHome === undefined
      ? {}
      : { alreadyLookedAfterByHome: props.alreadyLookedAfterByHome }),
  });
  if (props.offer.kind === 'unavailable') return null;
  const selectedId = lookedAfterByChoiceId(props.value);
  const rows: HappierRadioChoiceOption<string>[] = options.map((option) => ({
    id: option.id,
    title: option.label,
    description: option.description,
    ...(option.fieldFact ? { trailing: option.fieldFact } : {}),
    ...(option.choice.kind === 'home' && selectedId === option.id && props.homeDetail
      ? { detail: props.homeDetail }
      : {}),
  }));
  return (
    <HappierRadioChoiceList
      presentation="rows"
      theme={theme}
      options={rows}
      value={selectedId}
      onChange={(id) => {
        const option = options.find((candidate) => candidate.id === id);
        if (option) props.onChange(option.choice);
      }}
      accessibilityLabel={props.accessibilityLabel}
      testIDPrefix={props.testID ?? 'looked-after-by'}
      {...(props.disabled ? { disabled: true } : {})}
    />
  );
}

export type HomeTokenInformationProps = Readonly<{
  offer: AlwaysOnOffer;
  testID?: string;
  /** Whether the Account the token is kept for is end-to-end encrypted. Unless it is known to be, nothing is claimed. */
  sessionsEndToEndEncrypted?: boolean;
} & (
  | ({
      /** The provider whose token the Home keeps ("Hetzner"). */
      providerName: string;
    } & (
      | {
          purpose?: 'server';
          /** The server it is kept for ("vps-1"). */
          machineName: string;
          canControlPower: boolean;
        }
      /** A one-off machine the Home creates, wakes and stops for a Session (lab machine-pick-1204 o-2cloud). */
      | { purpose: 'oneOffMachine'; machineName: string }
      /** A platform deploy token: the Home reads it to deploy, so the block says it is not end-to-end encrypted. */
      | { purpose: 'deploy' }
    ))
  /**
   * A chat bot token the Home reads only to tell that chat it is waking the person's stopped machine, or that it could
   * not. The field above it already names the bot, so the block names no provider.
   */
  | { purpose: 'statusNotice' }
  /** A chat bot token the Home reads to send the checks and reports the person approved to the chat chosen for each. */
  | { purpose: 'automationResult' }
)>;

/**
 * How the Home protects the provider token when it looks after a server or deploys for the person: information, not a
 * switch. Choosing the Home and pressing the primary is the consent. Draws nothing unless the offer is the Home's.
 */
export function HomeTokenInformation(
  props: HomeTokenInformationProps,
): ReactElement | null {
  const theme = usePluginTheme();
  const t = usePluginTranslation();
  if (props.offer.kind === 'unavailable') return null;
  const T = 'happier.plugin-ui.alwaysOn.token';
  const glyph = (name: IconName) => <LeaderGlyph name={name} />;
  const home = props.offer.homeName;
  const usedFor = props.purpose === 'automationResult'
    ? t(`${T}.usedFor.automationResult`, 'sends the checks and reports you approve to the Telegram chat you choose for each')
    : props.purpose === 'statusNotice'
    ? t(`${T}.usedFor.statusNotice`, 'tells your chat when {home} wakes your machine or can’t start it', { home })
    : props.purpose === 'deploy'
    ? t(`${T}.usedFor.deploy`, 'deploys to {provider}, even when your devices are off', { provider: props.providerName })
    : props.purpose === 'oneOffMachine'
      ? t(`${T}.usedFor.oneOff`, 'create, wake and stop {machine}', { machine: props.machineName })
      : props.canControlPower
        ? t(`${T}.usedFor.power`, 'start, reboot and checks for {machine}', { machine: props.machineName })
        : t(`${T}.usedFor.checks`, 'checks for {machine}', { machine: props.machineName });
  return (
    <HappierDecisionBlock
      frame="quiet"
      theme={theme}
      testID={props.testID ?? 'home-token-information'}
      title={props.purpose === 'statusNotice' || props.purpose === 'automationResult'
        ? t(`${T}.title.unnamed`, 'How {home} protects this token', { home })
        : t(`${T}.title`, 'How {home} protects this {provider} token', {
          home,
          provider: props.providerName,
        })}
    >
      <HappierMetadata
        presentation="leaders"
        theme={theme}
        entries={[
          {
            label: t(`${T}.usedFor`, 'used for'),
            glyph: glyph('run'),
            value: usedFor,
          },
          // The Home reads every token it keeps to act with it, so each one says it is the end-to-end exception.
          {
            label: t(`${T}.readable`, 'this token'),
            glyph: glyph('locked'),
            value: props.purpose === 'deploy'
              ? t(`${T}.readable.value`, '{home} can read it to deploy; it is not end-to-end encrypted', { home })
              : props.purpose === 'statusNotice' || props.purpose === 'automationResult'
                ? t(`${T}.readable.statusNotice`, '{home} can read it to send only those messages; it is not end-to-end encrypted', { home })
                : t(`${T}.readable.act`, '{home} can read it to act for you; it is not end-to-end encrypted', { home }),
          },
          ...(props.sessionsEndToEndEncrypted !== true ? [] : [{
            label: t(`${T}.sessions`, 'your sessions'),
            glyph: glyph('conversations'),
            value: t(`${T}.sessions.value`, 'stay end-to-end encrypted'),
          }]),
          {
            label: t(`${T}.remove`, 'remove anytime'),
            glyph: glyph('refresh'),
            value: t(`${T}.remove.value`, 'Settings → Secrets'),
          },
        ]}
      />
    </HappierDecisionBlock>
  );
}
