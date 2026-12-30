import * as React from 'react';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierDisclosureToggle, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import type { MachineResourceAttentionV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { MachineFactCells, type MachineFactCell } from '@/components/machines/MachineFactCells';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import {
  formatMachineBytes,
  resolveLimitTone,
  type MachineVitalsExtras,
} from './machineVitalsPresentation';
import { formatVitalsPercent } from './vitalsFormat';

type Fact = Readonly<{
  key: string;
  label: string;
  value: string;
  detail: string | null;
}>;

const THERMAL_KEYS = {
  nominal: 'machineVitals.more.thermal.nominal',
  fair: 'machineVitals.more.thermal.fair',
  serious: 'machineVitals.more.thermal.serious',
  critical: 'machineVitals.more.thermal.critical',
} as const;

const LIMIT_KEYS = {
  files: 'machineVitals.more.limits.files',
  ptys: 'machineVitals.more.limits.ptys',
  processes: 'machineVitals.more.limits.processes',
  inotify: 'machineVitals.more.limits.inotify',
} as const;

function durationWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  if (hours === 0) return t('machineVitals.more.minutes', { minutes: rest });
  return rest === 0
    ? t('machineVitals.more.hours', { hours })
    : t('machineVitals.more.hoursMinutes', { hours, minutes: rest });
}

/** The facts this machine reports beyond the four vitals, in a fixed order; anything it cannot give is left out. */
export function buildMachineMoreFromFacts(
  extras: MachineVitalsExtras,
): readonly Fact[] {
  const facts: Fact[] = [];
  const battery = extras.battery;
  if (battery) {
    const detail =
      battery.state === 'full'
        ? t('machineVitals.more.battery.full')
        : battery.state === 'charging'
          ? battery.minutesToFull !== undefined
            ? t('machineVitals.more.battery.chargingUntil', {
                duration: durationWords(battery.minutesToFull),
              })
            : t('machineVitals.more.battery.charging')
          : battery.minutesToEmpty !== undefined
            ? t('machineVitals.more.battery.left', {
                duration: durationWords(battery.minutesToEmpty),
              })
            : t('machineVitals.more.battery.onBattery');
    facts.push({
      key: 'battery',
      label: t('machineVitals.more.battery.title'),
      value: `${formatVitalsPercent(battery.pct)}%`,
      detail,
    });
  }
  const gpus = extras.gpu ?? [];
  if (gpus.length > 0) {
    const first = gpus[0]!;
    const sameModel = gpus.every((gpu) => gpu.name === first.name);
    const awake = gpus.filter((gpu) => gpu.powerState !== 'off');
    const off = gpus.filter((gpu) => gpu.powerState === 'off');
    const busy = awake.flatMap((gpu) =>
      gpu.busyPct === undefined ? [] : [gpu.busyPct],
    );
    const used = gpus.reduce((sum, gpu) => sum + (gpu.memUsedBytes ?? 0), 0);
    const total = gpus.reduce((sum, gpu) => sum + (gpu.memTotalBytes ?? 0), 0);
    const totalReported = off.length === 0 && gpus.every((gpu) => gpu.memTotalBytes !== undefined);
    const usedReported = gpus.every((gpu) => gpu.memUsedBytes !== undefined);
    const name =
      gpus.length === 1
        ? first.name
        : sameModel
          ? t('machineVitals.more.gpu.several', {
              count: gpus.length,
              name: first.name,
            })
          : t('machineVitals.more.gpu.andMore', {
              name: first.name,
              count: gpus.length - 1,
            });
    const detail = [
      name,
      awake.length > 0 ? off.map((gpu) => `${gpu.name}: ${t('common.off')}`).join(' · ') || null : null,
      gpus.length === 1 && first.cores !== undefined
        ? t('machineVitals.more.gpu.cores', { count: first.cores })
        : null,
      totalReported && total > 0
        ? t('machineVitals.more.gpu.memory', {
            used: usedReported ? formatMachineBytes(used, 'memory') : t('machineVitals.unmeasured'),
            total: formatMachineBytes(total, 'memory'),
          })
        : null,
    ]
      .filter(Boolean)
      .join(' · ');
    facts.push({
      key: 'gpu',
      label: t('machineVitals.more.gpu.title'),
      value:
        awake.length === 0
          ? t('common.off')
          : busy.length > 0
            ? `${formatVitalsPercent(busy.reduce((sum, value) => sum + value, 0) / busy.length)}%`
            : t('machineVitals.unmeasured'),
      detail,
    });
  }
  const thermal = extras.thermal;
  if (thermal?.state) {
    facts.push({
      key: 'thermal',
      label: t('machineVitals.more.thermal.title'),
      value: t(THERMAL_KEYS[thermal.state]),
      detail: thermal.throttled === undefined ? null : thermal.throttled
        ? t('machineVitals.more.thermal.throttled')
        : t('machineVitals.more.thermal.notThrottled'),
    });
  } else if (thermal?.tempC !== undefined) {
    facts.push({
      key: 'temperature',
      label: t('machineVitals.more.temperature.title'),
      value: t('machineVitals.more.temperature.value', {
        degrees: Math.round(thermal.tempC),
      }),
      detail:
        [
          thermal.sensor && /(?:package|cpu|pkg|tctl|tdie)/iu.test(thermal.sensor)
            ? t('machineVitals.cpu.title')
            : null,
          thermal.fanPct !== undefined
            ? t('machineVitals.more.temperature.fans', {
                percent: Math.round(thermal.fanPct),
              })
            : null,
          thermal.throttled ? t('machineVitals.more.thermal.throttled') : null,
        ]
          .filter(Boolean)
          .join(' · ') || null,
    });
  } else if (thermal?.throttled === true) {
    facts.push({ key: 'thermal', label: t('machineVitals.more.thermal.title'),
      value: t('machineVitals.more.thermal.throttled'), detail: null });
  }
  const shm = extras.sharedMemory;
  if (shm) {
    facts.push({
      key: 'shm',
      label: t('machineVitals.more.sharedMemory.title'),
      value: formatMachineBytes(shm.availableBytes, 'memory'),
      detail: t('machineVitals.more.sharedMemory.detail', {
        total: formatMachineBytes(shm.totalBytes, 'memory'),
      }),
    });
  }
  return facts;
}

/**
 * "More from <machine>" (lab `rv` O / OE): battery, GPU, thermal state or temperature, shared memory in a
 * container — only what this machine reports, never an empty tile — then the enforced limits it reports
 * (open files, terminals, processes, file watches) as one more cell; a limit fully used takes the attention ink.
 */
export const MachineMoreFrom = React.memo(function MachineMoreFrom(
  props: Readonly<{
    machineName: string;
    extras: MachineVitalsExtras;
    attention: MachineResourceAttentionV1 | null;
    expanded: boolean;
    onExpandedChange(expanded: boolean): void;
  }>,
) {
  const language = usePreferredLanguage();
  const disclosure = useCoreDisclosureToggleBinding();
  const cells = React.useMemo((): readonly MachineFactCell[] => {
    const facts = buildMachineMoreFromFacts(props.extras);
    const limits = props.extras.limits;
    const entries = limits
      ? (['files', 'ptys', 'processes', 'inotify'] as const).flatMap((key) => {
          const limit = limits[key];
          if (!limit) return [];
          const count = formatWithCachedNumberFormatter(limit.used);
          const values = { name: t(LIMIT_KEYS[key]), used: key === 'inotify' ? `≈${count}` : count };
          return [{
            // The signed/unsigned 64-bit kernel infinity sentinels round to these JSON numbers.
            value: limit.max === 2 ** 63 || limit.max === 2 ** 64
              ? t('machineVitals.more.limits.unlimitedEntry', values)
              : t('machineVitals.more.limits.entry', { ...values, max: formatWithCachedNumberFormatter(limit.max) }),
            needsYou: resolveLimitTone(props.attention, key) !== 'calm',
          }];
        })
      : [];
    if (entries.length === 0) return facts;
    // Limits is one more cell of the grid (lab `more3`): the limit that needs a look leads, the others follow on its
    // quiet line, so a short fact never stretches across the page as a row of its own (R4-9).
    const lead = entries.find((entry) => entry.needsYou) ?? entries[0]!;
    const rest = entries.filter((entry) => entry !== lead);
    return [
      ...facts,
      {
        key: 'limits',
        testID: 'machine-vitals-limits',
        label: t('machineVitals.more.limits.title'),
        value: lead.value,
        valueNeedsYou: lead.needsYou,
        detail: rest.length > 0 ? rest.map((entry) => entry.value).join(' · ') : null,
        detailNeedsYou: rest.some((entry) => entry.needsYou),
      },
    ];
  }, [language, props.extras, props.attention]);
  if (cells.length === 0) return null;
  return (
    <ItemGroup
      title={<HappierDisclosureToggle {...disclosure}
        caret={disclosure.renderCaret(props.expanded)}
        testID="machine-vitals-more-toggle"
        label={t('machineVitals.more.title', { machine: props.machineName })}
        // The section's own title with its note on the same line (lab b1 "More from …  reported by this machine").
        renderLabel={(label) => <Text style={styles.title}>{label}
          <Text style={styles.note}>{`\u00A0\u00A0\u00A0${t('machineVitals.more.reported')}`}</Text></Text>}
        open={props.expanded}
        onPress={() => props.onExpandedChange(!props.expanded)}
      />}
    >
      {props.expanded ? <View testID="machine-vitals-more">
        <MachineFactCells cells={cells} />
      </View> : null}
    </ItemGroup>
  );
});

const styles = StyleSheet.create((theme) => ({
  title: {
    ...Typography.default('bold'),
    ...happierPageTextMetrics('sectionTitle'),
    color: theme.colors.text.primary,
  },
  note: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.secondary,
  },
}));
