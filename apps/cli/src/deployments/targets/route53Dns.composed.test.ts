import { expect, it } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { createDomainDnsActionsForHost } from './domainDnsActionsForHost.js';
import * as entry from '../../../../../packages/plugins/dns-route53/src/index.js';
import { activateAccount } from '../../../../../packages/plugins/dns-route53/src/accountRuntime.js';
import { account as credentialRef, answer, bodyText, changedXml, connectedAccounts, errorXml, recordSetsXml, zonesXml,
} from '../../../../../packages/plugins/dns-route53/src/route53.fixtures.js';

const dns = [{ name: 'app.example.test', type: 'CNAME', value: 'target.vercel-dns.com' },
  { name: '_proof.app.example.test', type: 'TXT', value: 'verification' }];
const content = { hostname: 'app.example.test', target: { kind: 'provider' }, providerObservation: {
  v: 1, hostname: 'app.example.test', state: 'pending', dns } };
const domain = { v: 1, id: 'domain', environmentId: 'environment', targetLinkId: 'link', revision: 4, state: 'pending',
  contentArtifactId: 'artifact', contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 };

it.each(['daemon-root', 'portable-account'] as const)('finds the hosted zone, then writes the retained reviewed Domain records at AWS through the %s leaf', async target => {
  const requests: HttpRequest[] = [];
  let writing = false;
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    if (request.method !== 'POST') return answer(request.url.includes('/rrset') ? recordSetsXml()
      : zonesXml([{ id: 'Z1D633PJN98FT9', name: 'example.test' }]));
    // As AWS does: one change per zone at a time.
    if (writing) return answer(errorXml('PriorRequestNotComplete', 'The request was rejected because Route 53 was still processing a prior request.'), 400);
    writing = true;
    await new Promise(resolve => setTimeout(resolve, 20));
    writing = false;
    return answer(changedXml);
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest,
    module: target === 'daemon-root' ? entry : { ...entry, activateAccount }, services: { http, connectedAccounts } });
  // The storage/artifact ports are network boundaries; preparation, child admission, plugin activation and schemas stay real.
  const owner = createDomainDnsActionsForHost({
    readEnvironment: async () => ({ environment: { revision: 2 } }),
    storage: async () => ({ ok: true, environmentId: 'environment', revision: 2, domain }),
    open: async () => ({ artifactId: 'artifact', revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: 'deployment-domain.v1', title: 'App' }, body: JSON.stringify(content) }),
  } as Parameters<typeof createDomainDnsActionsForHost>[0]);
  const actionId = 'deployments.domains.dns.create';
  const surface = target === 'daemon-root' ? 'cli' as const : 'ui' as const;
  const context = { surface, authority: 'present_user' as const, serverId: 'home', signal: new AbortController().signal };
  try {
    // The zone and the records Action come from the plugin's own zone read, as the App's picker takes them.
    const picked = await kit.invokeAction('zones-read', { credentialRef, hostname: 'app.example.test' }, { surface }) as unknown as {
      zones: readonly { zoneId: string }[]; dnsRecordAction: { pluginId: string; localId: string } };
    const input = { serverId: 'home', environmentId: 'environment', domainId: 'domain', expectedDomainRevision: 4,
      expectedRevision: 2, requestKey: 'dns-create', dns: { action: picked.dnsRecordAction, credentialRef, zoneId: picked.zones[0]!.zoneId, ttl: 300 } };
    const plan = await owner({ actionId, input, context });
    if (!plan || !('children' in plan)) throw new Error('Missing reviewed DNS children');
    const port = createHostReviewedChildPortV1({ actionId, input, context, plan, reviewAdmitted: true,
      policies: plan.children.map(child => ({ action: child.action, role: child.role!, surface })),
      execute: async envelope => ({ ok: true, result: await kit.invokeAction(envelope.action.localId, envelope.input, { surface }) }),
    });
    await expect(owner.execute(actionId, input, { ...context, hostReviewedChild: port })).resolves.toMatchObject({
      ok: true, result: { records: [{ name: 'app.example.test.', result: { kind: 'pending', changeId: '/change/C2682N5HXP0BZ4' } },
        { name: '_proof.app.example.test.', result: { kind: 'pending' } }] },
    });
    const writes = requests.filter(request => request.method === 'POST');
    expect(writes.map(request => new URL(request.url).pathname)).toEqual(dns.map(() => '/2013-04-01/hostedzone/Z1D633PJN98FT9/rrset/'));
    expect(writes.map(request => /<Name>(.*?)<\/Name>.*<Value>(.*?)<\/Value>/u.exec(bodyText(request))?.slice(1))).toEqual([
      ['app.example.test.', 'target.vercel-dns.com'], ['_proof.app.example.test.', '&quot;verification&quot;']]);
  } finally { await kit.dispose(); }
});
