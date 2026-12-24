import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';
import { useDeploymentDomainIngressFields, type DomainIngressInspection } from './DeploymentDomainIngressFields';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
afterEach(standardCleanup);

it('selects a connected DNS account and consumes the zone producer Action without preparing record values or reading tunnels', async () => {
  const credentialRef = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'dns-account' };
  const action = { pluginId: 'happier.deploy.cloudflare', localId: 'records-from-zone-producer' };
  // This public inspect port terminates the front-door Action transport. Provider parsing and form state stay real.
  const inspect = vi.fn<DomainIngressInspection>(async () => ({ ok: true, value: { kind: 'ready',
    zones: [{ zoneId: 'dns-zone', name: 'example.test' }], options: [], dnsRecordAction: action } }));
  let result: unknown;
  function Form() {
    const options = { hostname: 'app.example.test', busy: false, inspect, enabled: true, dnsRecordsOnly: true };
    const fields = useDeploymentDomainIngressFields(options);
    result = fields;
    return fields.fields;
  }
  const screen = await renderAccountScreen(<Form />);
  try {
    const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
    await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account', account: credentialRef }, null));
    await screen.pressByTestIdAsync('project-deployments.environment.domains.add.ingress.zones.read');
    expect(result).toMatchObject({ dns: { action, credentialRef, zoneId: 'dns-zone', ttl: 1 } });
    expect(inspect).toHaveBeenCalledExactlyOnceWith('happier.deploy.cloudflare/actions/workers-domain-zones-read',
      { credentialRef, hostname: 'app.example.test' }, { signal: expect.any(AbortSignal) });
    expect(screen.findByTestId('project-deployments.environment.domains.add.ingress.read')).toBeNull();
    expect(screen.findByTestId('project-deployments.environment.domains.add.ingress.imageRef')).toBeNull();
    await act(async () => screen.findByTestId('project-deployments.environment.domains.add.ingress.ttl')!.props.onChangeText('300'));
    expect(result).toMatchObject({ dns: { action, credentialRef, zoneId: 'dns-zone', ttl: 300 } });
  } finally { await screen.unmount(); }
});

it('adds the records at AWS when Route 53 is the chosen DNS provider, with its own account, zones and TTL', async () => {
  const id = 'project-deployments.environment.domains.add.ingress';
  const cloudflareRef = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'cloudflare-account' };
  const credentialRef = { service: { pluginId: 'happier.dns.route53', localId: 'aws' }, accountId: 'aws-account' };
  const action = { pluginId: 'happier.dns.route53', localId: 'records-create' };
  const inspect = vi.fn<DomainIngressInspection>(async () => ({ ok: true, value: { kind: 'ready',
    zones: [{ zoneId: 'Z1D633PJN98FT9', name: 'example.test' }], dnsRecordAction: action } }));
  let dns: unknown;
  function Form() {
    const fields = useDeploymentDomainIngressFields({ hostname: 'app.example.test', busy: false, inspect, enabled: true, dnsRecordsOnly: true });
    dns = fields.dns;
    return fields.fields;
  }
  const screen = await renderAccountScreen(<Form />);
  try {
    const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
    const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
    const chooser = () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!;
    await act(async () => chooser().props.onChange({ kind: 'account', account: cloudflareRef }, null));
    await act(async () => screen.findAllByType(ValueFieldSelect).find(node => node.props.testID === `${id}.provider`)!.props.onSelect('route53'));
    // The Cloudflare account does not follow the person to AWS.
    expect(chooser().props).toMatchObject({ value: null, declaration: { purpose: 'deploy.manage', service: credentialRef.service } });
    await act(async () => chooser().props.onChange({ kind: 'account', account: credentialRef }, null));
    await screen.pressByTestIdAsync(`${id}.zones.read`);
    expect(inspect).toHaveBeenCalledExactlyOnceWith('happier.dns.route53/actions/zones-read',
      { credentialRef, hostname: 'app.example.test' }, { signal: expect.any(AbortSignal) });
    expect(dns).toEqual({ action, credentialRef, zoneId: 'Z1D633PJN98FT9', ttl: 300 });
  } finally { await screen.unmount(); }
});

it('tells two zones of the same name apart by their ID and leaves the choice to the person', async () => {
  const id = 'project-deployments.environment.domains.add.ingress';
  const credentialRef = { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account' };
  const action = { pluginId: 'happier.deploy.cloudflare', localId: 'records-create' };
  const inspect = vi.fn<DomainIngressInspection>(async () => ({ ok: true, value: { kind: 'ready', dnsRecordAction: action, zones: [
    { zoneId: 'ZOLD', name: 'example.test' }, { zoneId: 'ZLIVE', name: 'example.test' }, { zoneId: 'ZOTHER', name: 'other.test' }] } }));
  let dns: unknown;
  function Form() {
    const fields = useDeploymentDomainIngressFields({ hostname: 'app.example.test', busy: false, inspect, enabled: true, dnsRecordsOnly: true });
    dns = fields.dns;
    return fields.fields;
  }
  const screen = await renderAccountScreen(<Form />);
  try {
    const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
    const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
    await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account', account: credentialRef }, null));
    await screen.pressByTestIdAsync(`${id}.zones.read`);
    const zone = () => screen.findAllByType(ValueFieldSelect).find(node => node.props.testID === `${id}.zone`)!;
    expect(zone().props).toMatchObject({ selectedId: null, items: [{ title: 'example.test (ZOLD)' }, { title: 'example.test (ZLIVE)' }, { title: 'other.test' }] });
    expect(dns).toBeUndefined();
    await act(async () => zone().props.onSelect('ZLIVE'));
    expect(dns).toMatchObject({ zoneId: 'ZLIVE' });
  } finally { await screen.unmount(); }
});
