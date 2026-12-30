import { expect, it } from 'vitest';
import { createDomainDnsActionsForHost } from './domainDnsActionsForHost.js';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectSettledApprovalExecution } from '@happier-dev/protocol/actions/executor/approvalResults';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { DeploymentDomainDnsRecordInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainDnsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import * as cloudflare from '../../../../../packages/plugins/deploy-cloudflare/src/index';

const actionId = 'deployments.domains.dns.create' as const;
const input = { serverId: 'home', environmentId: 'environment', domainId: 'domain', expectedDomainRevision: 4,
  expectedRevision: 2, requestKey: 'dns-create', dns: { action: { pluginId: 'happier.dns.route53', localId: 'records-create' },
    credentialRef: { service: { pluginId: 'happier.dns.route53', localId: 'aws' }, accountId: 'account' }, zoneId: 'Z123', ttl: 300 } };
const content = { hostname: 'app.example.test', target: { kind: 'provider' }, providerObservation: {
  v: 1, hostname: 'app.example.test', state: 'pending', dns: [{ name: 'app.example.test', type: 'A', value: '192.0.2.1' }] } };
const domain = { v: 1, id: 'domain', environmentId: 'environment', targetLinkId: 'link', revision: 4, state: 'pending',
  contentArtifactId: 'artifact', contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 };
it('admits the retained provider records and consumes them through the existing reviewed child issuer', async () => {
  // These host ports terminate authenticated storage/artifact reads; the Domain owner, parsers and child issuer are real.
  const host = {
    readEnvironment: async () => ({ environment: { revision: 2 } }),
    storage: async () => ({ ok: true, environmentId: 'environment', revision: 2, domain }),
    open: async () => ({ artifactId: 'artifact', revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment-domain.v1', title: 'App' }, body: JSON.stringify(content) }),
  };
  const spec = getActionSpec(actionId);
  expect(spec.inputSchema.parse(input)).toEqual(input);
  expect(spec.executionPlacement).toBe('machine');
  expect(spec.sideEffectClass).toBe('write');
  const owner = createDomainDnsActionsForHost(host as unknown as Parameters<typeof createDomainDnsActionsForHost>[0]);
  const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home', signal: new AbortController().signal };
  const plan = await owner({ actionId, input, context });
  expect(plan).toMatchObject({ children: [{ action: input.dns.action, input: { name: 'app.example.test.', values: ['192.0.2.1'], ttl: 300 } }] });
  if (!plan || !('children' in plan)) throw new Error('Missing admitted child plan');
  const effects: unknown[] = [];
  const port = createHostReviewedChildPortV1({ actionId, input, context, plan,
    policies: plan.children.map(child => ({ action: child.action, role: child.role!, surface: 'cli' as const })), reviewAdmitted: true,
    // The plugin gateway is the effect boundary; it receives the actual admitted Action envelope.
    execute: async envelope => { effects.push(envelope); return { ok: true, result: { kind: 'pending', changeId: '/change/C123' } }; },
  });
  expect(await owner.execute(actionId, input, { ...context, hostReviewedChild: port })).toMatchObject({ ok: true,
    result: { ok: true, domainId: 'domain', records: [{ name: 'app.example.test.', type: 'A', result: { kind: 'pending' } }] } });
  expect(effects).toHaveLength(1);
  expect(effects[0]).toMatchObject({ action: input.dns.action, input: { credentialRef: input.dns.credentialRef, name: 'app.example.test.', values: ['192.0.2.1'] } });
});

// A DNS host may refuse overlapping changes to one zone (Route 53 does); reading the records back has no such limit.
it.each([
  ['create', 'deployments.domains.dns.create', 'records-create', 1],
  ['verify', 'deployments.domains.dns.verify', 'records-verify', 2],
] as const)('runs %s children with the right overlap and keeps record order', async (_name, childActionId, localId, overlap) => {
  const multiContent = { ...content, providerObservation: { ...content.providerObservation, dns: [
    { name: 'app.example.test', type: 'A', value: '192.0.2.1' },
    { name: '_verify.app.example.test', type: 'TXT', value: 'token-1' }] } };
  const host = {
    readEnvironment: async () => ({ environment: { revision: 2 } }),
    storage: async () => ({ ok: true, environmentId: 'environment', revision: 2, domain }),
    open: async () => ({ artifactId: 'artifact', revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment-domain.v1', title: 'App' }, body: JSON.stringify(multiContent) }),
  };
  const childInput = { ...input, dns: { ...input.dns, action: { ...input.dns.action, localId } } };
  const owner = createDomainDnsActionsForHost(host as unknown as Parameters<typeof createDomainDnsActionsForHost>[0]);
  const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home', signal: new AbortController().signal };
  const plan = await owner({ actionId: childActionId, input: childInput, context });
  if (!plan || !('children' in plan)) throw new Error('Missing admitted child plan');
  expect(plan.children).toHaveLength(2);
  let inFlight = 0;
  let peakInFlight = 0;
  const port = createHostReviewedChildPortV1({ actionId: childActionId, input: childInput, context, plan,
    policies: plan.children.map(child => ({ action: child.action, role: child.role!, surface: 'cli' as const })), reviewAdmitted: true,
    execute: async envelope => {
      peakInFlight = Math.max(peakInFlight, ++inFlight);
      await new Promise(resolve => setTimeout(resolve, 20));
      inFlight -= 1;
      return { ok: true, result: { kind: 'pending', changeId: `/change/${(envelope as Readonly<{ input: Readonly<{ type: string }> }>).input.type}` } };
    },
  });
  await expect(owner.execute(childActionId, childInput, { ...context, hostReviewedChild: port })).resolves.toMatchObject({ ok: true,
    result: { ok: true, domainId: 'domain', records: [
      { name: 'app.example.test.', type: 'A', result: { kind: 'pending', changeId: '/change/A' } },
      { name: '_verify.app.example.test.', type: 'TXT', result: { kind: 'pending', changeId: '/change/TXT' } }] } });
  expect(peakInFlight).toBe(overlap);
});

type ChildAnswer = Awaited<ReturnType<NonNullable<ActionExecutorContext['hostReviewedChild']>['invoke']>>;
const accepted: ChildAnswer = { ok: true, result: { kind: 'pending', changeId: '/change/C1' } };
const occupied: ChildAnswer = { ok: false, errorCode: 'provider_request_failed', error: 'provider_request_failed',
  details: { phase: 'observe', remedy: 'Remove the other record, then try again.' } };
const unconfirmed: ChildAnswer = { ok: true, result: { kind: 'unknown', code: 'outcome_unknown' } };
const lost: ChildAnswer = { ok: false, errorCode: 'plugin_action_outcome_unknown', error: 'plugin_action_outcome_unknown' };
const addedRow = { kind: 'pending', changeId: '/change/C1' };
const refusedRow = { kind: 'refused', code: 'provider_request_failed' };

it('settles a lost Cloudflare POST acknowledgement as unknown and keeps its configured sibling', async () => {
  const writes: string[] = [];
  const http = createPluginHttpFixture({
    async request(request) {
      if (request.method === 'POST') {
        const { type } = JSON.parse(new TextDecoder().decode(request.body));
        writes.push(type);
        if (type === 'TXT') throw new Error('Connection closed before the acknowledgement');
      }
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
        success: true, result: request.method === 'GET' ? [] : { id: 'configured-cname' },
      })) };
    },
  });
  const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare, services: { http } });
  const cloudflareInput = { ...input, dns: { ...input.dns,
    action: { pluginId: cloudflare.manifest.id, localId: 'records-create' },
    credentialRef: { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'account' },
    zoneId: 'b'.repeat(32) } };
  try {
    const { result } = await createTwoRecords(async (_index, _cancel, childInput) => ({
      ok: true, result: await kit.invokeAction('records-create', childInput),
    }), cloudflareInput);
    expect(writes).toEqual(['CNAME', 'TXT']);
    if (!result) throw new Error('Expected the DNS result');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, actionArgs: cloudflareInput, summary: 'Create DNS records',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', actionId, requestId: 'dns-create' }, decision: { kind: 'approve', decidedAtMs: 2 } });
    const { request: settled } = projectSettledApprovalExecution({ request, actionId, exec: result,
      dispatchEffectAttempted: true, executedAtMs: 3 });
    expect(settled).toMatchObject({ status: 'outcome_unknown', execution: { ok: false, errorCode: 'outcome_unknown', effectAttempted: true } });
    expect(result).toMatchObject({ details: { records: [
      { type: 'CNAME', result: { kind: 'configured' } },
      { type: 'TXT', result: { kind: 'unknown', code: 'outcome_unknown' } },
    ] } });
  } finally { await kit.dispose(); }
});

// Cloudflare Pages lists a CNAME first. A person who keeps their live CNAME still needs the TXT record after it.
it.each([
  ['a refused record, then an added one', [occupied, accepted], 'provider_request_failed', [refusedRow, addedRow], true],
  ['an added record, then a refused one', [accepted, occupied], 'provider_request_failed', [addedRow, refusedRow], true],
  ['an unconfirmed record, then a refused one', [unconfirmed, occupied], 'provider_request_failed', [{ kind: 'unknown', code: 'outcome_unknown' }, refusedRow], true],
  ['a lost answer, then a refused record', [lost, occupied], 'provider_request_failed', [{ kind: 'unknown', code: 'plugin_action_outcome_unknown' }, refusedRow], true],
  ['an unreadable answer, then an added record', [{ ok: true, result: { odd: 1 } }, accepted], 'outcome_unknown', [{ kind: 'unknown', code: 'outcome_unknown' }, addedRow], true],
  ['two refused records', [occupied, { ...occupied, errorCode: 'deployment_access_denied' }], 'provider_request_failed', [refusedRow, { kind: 'refused', code: 'deployment_access_denied' }], undefined],
] as const)('tries every record and says what became of each: %s', async (_name, answers, errorCode, rows, effectAttempted) => {
  const { sent, result } = await createTwoRecords(index => answers[index]!);
  expect(sent).toEqual(['CNAME', 'TXT']);
  expect(result).toMatchObject({ ok: false, errorCode, details: { records: [
    { name: 'app.example.test.', type: 'CNAME', result: rows[0] },
    { name: '_verify.app.example.test.', type: 'TXT', result: rows[1] }] } });
  expect(result && 'effectAttempted' in result ? result.effectAttempted : undefined).toBe(effectAttempted);
  // The refused record's own way forward stays readable beside the list.
  if (errorCode === 'provider_request_failed') expect(result).toMatchObject({ details: { remedy: 'Remove the other record, then try again.' } });
});

it.each([['added', accepted, addedRow, 'cancelled'], ['refused', occupied, refusedRow, 'provider_request_failed']] as const)(
  'sends nothing more once the person cancels after an %s record', async (_name, answer, row, errorCode) => {
    const { sent, result } = await createTwoRecords((_index, cancel) => { cancel(); return answer; });
    expect(sent).toEqual(['CNAME']);
    expect(result).toMatchObject({ ok: false, errorCode, details: { records: [{ type: 'CNAME', result: row }] } });
  });

async function createTwoRecords(answer: (index: number, cancel: () => void,
  input: NonNullable<Parameters<NonNullable<ActionExecutorContext['hostReviewedChild']>['invoke']>[0]>['input']) => ChildAnswer | Promise<ChildAnswer>,
  requestInput = input) {
  const twoRecords = { ...content, providerObservation: { ...content.providerObservation, dns: [
    { name: 'app.example.test', type: 'CNAME', value: 'app.pages.dev' },
    { name: '_verify.app.example.test', type: 'TXT', value: 'token-1' }] } };
  const owner = createDomainDnsActionsForHost({
    readEnvironment: async () => ({ environment: { revision: 2 } }),
    storage: async () => ({ ok: true, environmentId: 'environment', revision: 2, domain }),
    open: async () => ({ artifactId: 'artifact', revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment-domain.v1', title: 'App' }, body: JSON.stringify(twoRecords) }),
  } as unknown as Parameters<typeof createDomainDnsActionsForHost>[0]);
  const cancelled = new AbortController();
  const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: 'home', signal: cancelled.signal };
  const plan = await owner({ actionId, input: requestInput, context });
  if (!plan || !('children' in plan)) throw new Error('Missing admitted child plan');
  const sent: string[] = [];
  const port = createHostReviewedChildPortV1({ actionId, input: requestInput, context, plan, reviewAdmitted: true,
    policies: plan.children.map(child => ({ action: child.action, role: child.role!, surface: 'cli' as const })),
    // The plugin gateway is the effect boundary.
    execute: async envelope => {
      if (!envelope || typeof envelope !== 'object' || !('input' in envelope)) throw new Error('Expected a reviewed DNS request');
      const record = DeploymentDomainDnsRecordInputV1Schema.parse(envelope.input);
      sent.push(record.type);
      return answer(sent.length - 1, () => cancelled.abort(), record);
    },
  });
  return { sent, result: await owner.execute(actionId, requestInput, { ...context, hostReviewedChild: port }) };
}
