import type { HappierMetadataEntry } from '../../presentation/content/Foundation.js';
import type { PluginTranslate } from '../PluginUiProvider.js';
import { LeaderGlyph } from './LeaderGlyph.js';
import type { AlwaysOnOffer } from './alwaysOnOffer.js';

const K = 'happier.plugin-ui.alwaysOn.managedServer';

type HostedOffer = Extract<AlwaysOnOffer, { kind: 'hosted' }>;

/** Which advantage leads the list: the one the surface is about. */
export type AlwaysOnFocus = 'channels' | 'monitoring' | 'deployments';

type AdvantageKey =
  | 'servers'
  | 'checks'
  | 'channels'
  | 'deploys'
  | 'voice'
  | 'capacity';

const FOCUS_LEADS: Readonly<Record<AlwaysOnFocus, AdvantageKey>> = {
  channels: 'channels',
  monitoring: 'checks',
  deployments: 'deploys',
};

/**
 * What the plan carrying Always-On includes, as plan facts (dotted leaders): the one list every Always-On surface
 * shows. Every number comes from the Home's plan config; a fact the plan does not set is left out rather than invented,
 * and nothing on a hosted Home reads "unlimited". The price is never repeated here: it shows once, on the choice row
 * or the block's title line. `focus` leads with the advantage the surface is about; `compact` (phone) keeps every
 * value short enough that no leader truncates at 390.
 */
export function alwaysOnPlanAdvantages(
  offer: HostedOffer,
  t: PluginTranslate,
  options: Readonly<{ focus?: AlwaysOnFocus; compact?: boolean }> = {},
): HappierMetadataEntry[] {
  const glyph = (name: Parameters<typeof LeaderGlyph>[0]['name']) => (
    <LeaderGlyph name={name} />
  );
  const compact = options.compact === true;
  const entries: Array<
    Readonly<{ key: AdvantageKey; entry: HappierMetadataEntry }>
  > = [];
  if (offer.includedManagedServers > 0) {
    entries.push({
      key: 'servers',
      entry: {
        label: t(`${K}.advantage.servers`, 'servers looked after'),
        glyph: glyph('database'),
        value:
          offer.extraServerPrice && !compact
            ? t(
                `${K}.advantage.servers.withExtra`,
                '{count} included, +{price} each extra',
                {
                  count: offer.includedManagedServers,
                  price: offer.extraServerPrice.amount,
                },
              )
            : t(`${K}.advantage.servers.value`, '{count} included', {
                count: offer.includedManagedServers,
              }),
      },
    });
  }
  if (offer.includedServerMonitors > 0) {
    entries.push({
      key: 'checks',
      entry: {
        label: t(`${K}.advantage.checks`, 'cloud checks'),
        glyph: glyph('pulse'),
        value: compact
          ? t(`${K}.advantage.checks.valueShort`, '{count} included', {
              count: offer.includedServerMonitors,
            })
          : t(`${K}.advantage.checks.value`, '{count}, around the clock', {
              count: offer.includedServerMonitors,
            }),
      },
    });
  }
  entries.push(
    {
      key: 'channels',
      entry: {
        label: t(`${K}.advantage.channels`, 'channels & triggers'),
        glyph: glyph('conversations'),
        value: compact
          ? t(`${K}.advantage.channels.valueShort`, '24/7')
          : t(
              `${K}.advantage.channels.value`,
              '24/7, even when your devices are off',
            ),
      },
    },
    {
      key: 'deploys',
      entry: {
        label: compact
          ? t(`${K}.advantage.deploys.short`, 'platform deploys')
          : t(`${K}.advantage.deploys`, 'deploys with no machine online'),
        glyph: glyph('globe'),
        value: compact
          ? t(`${K}.advantage.deploys.valueShort`, 'higher monthly limit')
          : t(`${K}.advantage.deploys.value`, 'higher monthly limit on Vercel, Railway, Cloudflare'),
      },
    },
  );
  if (offer.voiceMinutesPerMonth !== null) {
    entries.push({
      key: 'voice',
      entry: {
        label: t(`${K}.advantage.voice`, 'voice'),
        glyph: glyph('waveform'),
        value: t(`${K}.advantage.voice.value`, '{count} min a month', {
          count: offer.voiceMinutesPerMonth,
        }),
      },
    });
  }
  const capacity = [
    offer.machines === null
      ? null
      : t(`${K}.advantage.capacity.machines`, '{count} machines', {
          count: offer.machines,
        }),
    offer.agentsAtOnce === null
      ? null
      : t(`${K}.advantage.capacity.agents`, '{count} agents at once', {
          count: offer.agentsAtOnce,
        }),
  ].filter((part): part is string => part !== null);
  if (capacity.length > 0) {
    entries.push({
      key: 'capacity',
      entry: {
        label: t(`${K}.advantage.capacity`, 'capacity'),
        glyph: glyph('board'),
        value: capacity.join(' · '),
      },
    });
  }
  const lead = options.focus ? FOCUS_LEADS[options.focus] : null;
  const ordered =
    lead === null
      ? entries
      : [
          ...entries.filter(({ key }) => key === lead),
          ...entries.filter(({ key }) => key !== lead),
        ];
  return ordered.map(({ entry }) => entry);
}
