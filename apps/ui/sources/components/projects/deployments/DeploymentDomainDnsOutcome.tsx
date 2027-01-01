import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import * as React from 'react';
import { isRecord } from '@happier-dev/protocol/common/records';
import { DeploymentDomainDnsResultV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainDnsV1';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** A record the DNS provider refused or never confirmed is not a saved change: its reason stays with the form. */
export function settleDomainDnsRecords(result: ReturnType<(typeof DeploymentDomainDnsResultV1Schema)['parse']>) {
  const failed = result.records.flatMap(record => 'code' in record.result ? [record.result] : []);
  if (failed.length === 0) return result;
  // Each DNS plugin names an unreadable answer its own way; for the person it is one outcome: not confirmed.
  const refused = failed.find(record => record.kind === 'refused');
  return { ok: false as const, error: refused?.code ?? 'outcome_unknown', details: { records: result.records } };
}

/** What became of each record when they did not all arrive. One record needs no list: the banner is about it. */
export function DomainDnsRecordOutcomes(props: Readonly<{ details: unknown }>) {
  const records = answerReader(DeploymentDomainDnsResultV1Schema.shape.records).safeParse(isRecord(props.details) ? props.details.records : undefined).data ?? [];
  if (records.length < 2) return null;
  const named = (...kinds: readonly string[]) => records.filter(record => kinds.includes(record.result.kind))
    .map(record => `${record.name.replace(/\.$/u, '')} (${record.type})`).join(', ');
  const [added, refused, unknown] = [named('pending', 'configured'), named('refused'), named('unknown')];
  const at = 'project-deployments.environment.domains.dns.records';
  return (
    <>
      {added ? <SurfaceStateCard testID={`${at}.added`} size="line" kind="success"
        title={t('projects.deployments.editors.domainDnsRecordsAdded', { records: added })} /> : null}
      {refused ? <SurfaceStateCard testID={`${at}.refused`} size="line" kind="error"
        title={t('projects.deployments.editors.domainDnsRecordsRefused', { records: refused })} /> : null}
      {unknown ? <SurfaceStateCard testID={`${at}.unknown`} size="line" kind="warning"
        title={t('projects.deployments.editors.domainDnsRecordsUnknown', { records: unknown })} /> : null}
    </>
  );
}
