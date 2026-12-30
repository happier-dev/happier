import * as React from 'react';
import type { DatabaseCaptureSummaryV1 } from '@happier-dev/database-protocol';
import { captureSeverityWord } from '@happier-dev/plugin-ui/components';
import type { SelectionListFilter } from '@/components/ui/selectionList/_types';
import { t } from '@/text';
import type { TelemetryCaptureLogSelection, TelemetryCaptureReads } from './telemetryCaptureReads';

const ALL = '__all__';
const EMPTY: TelemetryCaptureLogSelection = {};

/** Logs use the same service chooser as telemetry; exact severity numbers are the capture Action's operand. */
export function useTelemetryCaptureLogFilters(reads: TelemetryCaptureReads | null) {
  const [chosen, setChosen] = React.useState<Readonly<{ reads: TelemetryCaptureReads | null; selection: TelemetryCaptureLogSelection }> | null>(null);
  const selection = chosen?.reads === reads ? chosen.selection : EMPTY;
  const filtersFor = (items: readonly DatabaseCaptureSummaryV1[]): readonly SelectionListFilter[] => {
    const services = [...new Set([...items.flatMap(item => item.serviceName ? [item.serviceName] : []),
      ...(selection.serviceName ? [selection.serviceName] : [])])].sort();
    const severities = [...new Set([...items.flatMap(item => item.severityNumber === null || item.severityNumber === undefined ? [] : [item.severityNumber]),
      ...(selection.severityNumber === undefined ? [] : [selection.severityNumber])])].sort((a, b) => a - b);
    const severityLabel = (level: number) => `${captureSeverityWord(level).toUpperCase()} (${level})`;
    return [{
      id: 'telemetry.capture.logs.service', testID: 'telemetry.capture.logs.service',
      label: t('deploymentTelemetry.metrics.service'),
      valueLabel: selection.serviceName ?? t('deploymentTelemetry.llm.allServices'),
      selectedId: selection.serviceName ?? ALL, muted: selection.serviceName === undefined,
      options: [{ id: ALL, label: t('deploymentTelemetry.llm.allServices') }, ...services.map(name => ({ id: name, label: name }))],
      onChange: id => setChosen({ reads, selection: id === ALL
        ? selection.severityNumber === undefined ? {} : { severityNumber: selection.severityNumber }
        : { ...selection, serviceName: id } }),
    }, {
      id: 'telemetry.capture.logs.severity', testID: 'telemetry.capture.logs.severity',
      label: t('deploymentTelemetry.logs.severity'),
      valueLabel: selection.severityNumber === undefined ? t('deploymentTelemetry.logs.allSeverities') : severityLabel(selection.severityNumber),
      selectedId: selection.severityNumber === undefined ? ALL : String(selection.severityNumber), muted: selection.severityNumber === undefined,
      options: [{ id: ALL, label: t('deploymentTelemetry.logs.allSeverities') }, ...severities.map(level => ({ id: String(level), label: severityLabel(level) }))],
      onChange: id => setChosen({ reads, selection: id === ALL
        ? selection.serviceName === undefined ? {} : { serviceName: selection.serviceName }
        : { ...selection, severityNumber: Number(id) } }),
    }];
  };
  const hasSelection = selection.serviceName !== undefined || selection.severityNumber !== undefined;
  return { selection, hasSelection, filtersFor };
}
