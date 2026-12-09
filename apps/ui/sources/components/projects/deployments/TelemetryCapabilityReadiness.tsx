import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

import { formatTelemetryCapabilityStatus } from './telemetryCapabilityStatus';

type Samples = Readonly<{ metrics: number | null; appLlmCost: number | null; exceptions: number | null }>;

/**
 * "Getting ready" (lab p7Setup-waiting): each recorded choice that has kept nothing yet says so, from the collector
 * status owner. The Add telemetry handoff covers services the serving deploy found without OTLP keys and browser errors
 * that still need setup. A receiving choice leaves the section when no service needs setup.
 */
export function TelemetryCapabilityReadiness(props: Readonly<{
  lastReceivedAt: number | null | undefined;
  samples: Samples | undefined;
  servicesWithoutOtlp?: readonly string[];
  recorded: Readonly<{ metrics: boolean; appLlmCost: boolean; exceptions: boolean }>;
  onAddTelemetry: (() => void) | null;
  addingTelemetry: boolean;
}>) {
  const { lastReceivedAt, samples, recorded } = props;
  const missingVariables = props.servicesWithoutOtlp?.length
    ? t('deploymentTelemetry.readiness.addVariables', { services: props.servicesWithoutOtlp.join(', ') }) : undefined;
  const rows = [
    { id: 'requests', title: t('deploymentTelemetry.sheet.requests'),
      description: missingVariables ?? t('deploymentTelemetry.sheet.requestsDescription'),
      at: lastReceivedAt },
    ...(recorded.exceptions ? [{ id: 'exceptions', title: t('deploymentTelemetry.sheet.exceptions'),
      description: t('deploymentTelemetry.sheet.exceptionsDescription'), at: samples?.exceptions }] : []),
    ...(recorded.appLlmCost ? [{ id: 'llm', title: t('deploymentTelemetry.sheet.llm'),
      description: t('deploymentTelemetry.sheet.llmDescription'), at: samples?.appLlmCost }] : []),
    ...(recorded.metrics ? [{ id: 'metrics', title: t('deploymentTelemetry.sheet.metrics'),
      description: t('deploymentTelemetry.sheet.metricsDescription'), at: samples?.metrics }] : []),
  ];
  const waiting = rows.filter(row => row.at === null || (row.id === 'requests' && missingVariables));
  if (waiting.length === 0) return null;
  return (
    <ItemGroup testID="project-deployments.telemetry.readiness" title={t('deploymentTelemetry.readiness.title')}
      description={t('deploymentTelemetry.readiness.description')}>
      {waiting.map(row => {
        const offersSetup = row.id === (missingVariables ? 'requests' : 'exceptions');
        const onAddTelemetry = offersSetup ? props.onAddTelemetry : null;
        const delivery = row.at === undefined || (row.id === 'requests' && missingVariables)
          ? undefined : formatTelemetryCapabilityStatus(row.at);
        return <Item
          key={row.id}
          testID={`project-deployments.telemetry.readiness.${row.id}`}
          title={row.title}
          subtitle={onAddTelemetry && delivery ? `${delivery} · ${row.description}` : row.description}
          detail={onAddTelemetry ? undefined : delivery}
          mode="info"
          showChevron={false}
          rightElementOutsidePressable
          rightElement={onAddTelemetry ? (
            <RoundButton testID={`project-deployments.telemetry.${row.id}.add-telemetry`} size="small" display="secondary"
              title={t('deploymentTelemetry.menu.addTelemetry')} onPress={onAddTelemetry}
              disabled={props.addingTelemetry} loading={props.addingTelemetry} />
          ) : undefined}
        />;
      })}
    </ItemGroup>
  );
}
