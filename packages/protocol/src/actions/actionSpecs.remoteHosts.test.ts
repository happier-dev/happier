import { describe, expect, it } from 'vitest';
import { listActionSpecs } from './actionSpecs.js';
import { ActionIdSchema } from './actionIds.js';
import { getActionRequiredServerFeatureId } from './actionRequiredServerFeature.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { prepareApprovalRequest } from './executor/approvalPreparation.js';
import { formatSharedSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { RemoteHostSaveActionInputV1Schema } from '../remoteHosts/remoteHostActionsV1.js';

describe('Remote host Action parity', () => {
  it('exposes configured SSH discovery as a closed client read for agents', () => {
    const spec = listActionSpecs().find(row => String(row.id) === 'remote_hosts.ssh.discover');
    expect(spec).toBeDefined();
    expect(spec?.executionPlacement).toBe('client');
    expect(spec?.sideEffectClass).toBe('read');
    expect(spec?.surfaces.agent).toBe(true);
    expect(spec?.surfaces.mcp).toBe(true);
    expect(spec?.inputSchema.safeParse({}).success).toBe(true);
    expect(spec?.inputSchema.safeParse({ path: '/other/config' }).success).toBe(false);
    const hosts = [{ id: 'builder', alias: 'builder', hostname: 'builder.test', port: 22,
      username: 'dev', source: 'ssh-config', sourcePath: '/home/dev/.ssh/config' }];
    expect(spec?.outputSchema.safeParse({ status: 'listed', hosts }).success).toBe(true);
    expect(spec?.outputSchema.safeParse({ status: 'listed', hosts: [{ ...hosts[0], password: 'secret' }] }).success).toBe(false);
  });
  it('exposes active tunnel inventory through the existing client read and approval policy', () => {
    const spec = listActionSpecs().find(row => String(row.id) === 'remote_hosts.tunnel.list');
    expect(spec).toBeDefined();
    expect(spec?.executionPlacement).toBe('client');
    expect(spec?.sideEffectClass).toBe('read');
    expect(spec?.surfaces.agent).toBe(true);
    expect(spec?.inputSchema.safeParse({}).success).toBe(true);
    expect(spec?.inputSchema.safeParse({ hostId: 'unaddressed' }).success).toBe(false);
    if (!spec) throw new Error('Tunnel inventory must be declared');
    const existingRead = listActionSpecs().find(row => row.id === 'remote_hosts.trusted_keys.list');
    if (!existingRead) throw new Error('Existing client read policy must be declared');
    const context = { surface: 'agent', authority: 'account_automation' } as const;
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input: {}, context }).required)
      .toBe(resolveActionApprovalRouting({ actionId: existingRead.id, spec: existingRead, input: {}, context }).required);
  });
  it('admits the native supervisor inventory as an immediate read rather than a fabricated desktop task', () => {
    const spec = listActionSpecs().find(row => String(row.id) === 'remote_hosts.tunnel.list');
    expect(spec?.outputSchema.safeParse({ status: 'listed', native: { leases: [], platformLimitations: [] } }).success).toBe(true);
  });
  it('addresses relay access status by admitted Remote host instead of accepting SSH credentials', () => {
    const spec = listActionSpecs().find(row => String(row.id) === 'remote_hosts.relay.access.status');
    expect(spec).toBeDefined();
    expect(spec?.executionPlacement).toBe('client');
    expect(spec?.safety).toBe('safe');
    expect(spec?.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4 }).success).toBe(true);
    expect(spec?.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4, ssh: { password: 'secret' } }).success).toBe(false);
  });
  it('keeps Account catalog and SSH Actions behind the incumbent Remote host management decision', () => {
    for (const id of ['remote_hosts.list', 'remote_hosts.save', 'remote_hosts.credential.change', 'remote_hosts.personal_home.erase']) {
      expect(getActionRequiredServerFeatureId(id)).toBe('remoteHosts.management');
    }
  });
  it('admits every existing host menu operation with its addressed host', () => {
    const ids = ['remote_hosts.connect', 'remote_hosts.setup_as_machine', 'remote_hosts.relay.use',
      'remote_hosts.relay.test', 'remote_hosts.cli.install_or_update',
      'remote_hosts.daemon.install_or_update', 'remote_hosts.daemon.start', 'remote_hosts.daemon.stop',
      'remote_hosts.daemon.restart', 'remote_hosts.relay.status', 'remote_hosts.relay.install_or_update',
      'remote_hosts.relay.start', 'remote_hosts.relay.stop', 'remote_hosts.relay.restart'];
    const specs = listActionSpecs();
    for (const id of ids) {
      expect(ActionIdSchema.safeParse(id).success, id).toBe(true);
      const spec = specs.find(spec => String(spec.id) === id);
      expect(spec, id).toBeDefined();
      expect(spec?.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4 }).success, id).toBe(true);
      expect(spec?.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4, ssh: { target: 'other-host' } }).success, id).toBe(false);
    }
  });

  it('requires Ask first for actual relay configure and disable, with closed captured task input', () => {
    const spec = listActionSpecs().find(spec => spec.id === 'remote_hosts.relay.configure');
    if (!spec) throw new Error('Relay configuration must be declared');
    expect(spec.safety).toBe('danger');
    for (const operation of [{ kind: 'configure', config: { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.test' }, credentialRefs: [] } }, { kind: 'disable' }]) {
      const input = { hostId: 'host-a', expectedRevision: 4, operation };
      expect(spec.inputSchema.safeParse(input).success).toBe(true);
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input,
        context: { surface: 'ui', authority: 'present_user' } }))
        .toMatchObject({ required: false, uiConfirmationRequired: true });
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input,
        settings: { v: 1, approvalWaivedSurfaces: { 'remote_hosts.relay.configure': ['ui'] } },
        context: { surface: 'ui', authority: 'present_user' } }).required).toBe(false);
    }
    expect(spec.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4 }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4,
      operation: { kind: 'configure', config: { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.test' }, credentialRefs: [], token: 'unexpected' } } }).success).toBe(false);
    expect(spec.outputSchema.safeParse({ status: 'task_started', taskId: 'relay-task' }).success).toBe(true);
    expect(spec.outputSchema.safeParse({ status: 'opened', route: '/settings/remote-hosts/host-a' }).success).toBe(false);
    expect(spec.approvalInputCustody).toBe('live_only');
    const credentialBearingInput = { hostId: 'host-a', expectedRevision: 4,
      operation: { kind: 'configure', config: { provider: { kind: 'builtin', id: 'cloudflareNamed' },
        config: { hostname: 'private.example', token: 'private-token' }, credentialRefs: [] } } };
    expect(spec.inputSchema.safeParse(credentialBearingInput).success).toBe(true);
    const observed = spec.projectObservationInput?.(credentialBearingInput);
    const presentation = describeApprovalActionFields({ actionId: spec.id, actionArgs: observed });
    expect(observed).toMatchObject({ operation: { config: { config: { hostname: 'private.example' } } } });
    expect(JSON.stringify(observed)).not.toContain('private-token');
    expect(JSON.stringify(presentation)).not.toContain('private-token');
  });

  it.each([
    { kind: 'disable' },
    { kind: 'configure', config: { provider: { kind: 'builtin', id: 'localOnly' }, config: {}, credentialRefs: [] } },
    { kind: 'configure', config: { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.test/relay' }, credentialRefs: [] } },
    { kind: 'configure', config: { provider: { kind: 'builtin', id: 'cloudflareNamed' }, config: { hostname: 'relay.example.test' },
      credentialRefs: [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount', account: {
        service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'account-a' } } }] } },
  ])('presents the exact relay target and safe intent for $kind $config.provider.id', operation => {
    const spec = listActionSpecs().find(spec => spec.id === 'remote_hosts.relay.configure');
    if (!spec) throw new Error('Relay configuration must be declared');
    const input = { hostId: 'host-a', expectedRevision: 4, operation };
    const observed = spec.projectObservationInput?.(input);
    const presentation = describeApprovalActionFields({ actionId: spec.id, actionArgs: observed });
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'hostId', value: 'host-a' }));
    expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'operation.kind',
      value: operation.kind === 'disable' ? 'Disable relay' : 'Configure relay' }));
    expect(presentation.unrepresentable).toBeNull();
    if (operation.config) {
      expect(JSON.parse(String(presentation.rows.find(row => row.path === 'operation.config')?.value)))
        .toEqual(operation.config);
    } else {
      expect(presentation.rows.some(row => row.path === 'operation.config')).toBe(false);
    }
  });

  it('projects a credential-bearing LAN URL as its useful nonsecret address without restricting live input', () => {
    const spec = listActionSpecs().find(spec => spec.id === 'remote_hosts.relay.configure');
    if (!spec) throw new Error('Relay configuration must be declared');
    const input = { hostId: 'host-a', expectedRevision: 4, operation: { kind: 'configure',
      config: { provider: { kind: 'builtin', id: 'lan' },
        config: { url: 'https://lan-user:lan-password@relay.example.test/relay?token=lan-query-secret#lan-fragment-secret' }, credentialRefs: [] } } };
    expect(spec.inputSchema.parse(input)).toEqual(input);
    const observed = spec.projectObservationInput?.(input);
    const presentation = describeApprovalActionFields({ actionId: spec.id, actionArgs: observed });
    expect(JSON.parse(String(presentation.rows.find(row => row.path === 'operation.config')?.value)))
      .toEqual({ provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://relay.example.test/relay' }, credentialRefs: [] });
    for (const secret of ['lan-user', 'lan-password', 'lan-query-secret', 'lan-fragment-secret']) {
      expect(JSON.stringify(observed)).not.toContain(secret);
      expect(JSON.stringify(presentation)).not.toContain(secret);
    }
  });

  it('requires a captured host revision and consent before erasing its Personal Home', () => {
    const spec = listActionSpecs().find(spec => String(spec.id) === 'remote_hosts.personal_home.erase');
    expect(spec).toBeDefined();
    expect(spec?.safety).toBe('danger');
    expect(spec?.executionPlacement).toBe('client');
    expect(spec?.inputSchema.safeParse({ hostId: 'host-a', expectedRevision: 4 }).success).toBe(true);
    expect(spec?.inputSchema.safeParse({ hostId: 'host-a' }).success).toBe(false);
    expect(spec?.inputSchema.safeParse({ operation: 'erase', payload: {} }).success).toBe(false);
    if (!spec) throw new Error('Remote host erase must be declared');
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec,
      input: { hostId: 'host-a', expectedRevision: 4 },
      context: { surface: 'ui', authority: 'present_user' },
    })).toMatchObject({ required: false, uiConfirmationRequired: true });
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec,
      input: { hostId: 'host-a', expectedRevision: 4 },
      settings: { v: 1, approvalWaivedSurfaces: { 'remote_hosts.personal_home.erase': ['ui'] } },
      context: { surface: 'ui', authority: 'present_user' },
    }).required).toBe(false);
  });

  it.each([
    { revision: 'absent', target: 'builder@build.example', port: 2222, review: { hostname: 'build.example', port: 2222, username: 'builder' } },
    { revision: 4, target: 'builder@[2001:db8::7]:2200', port: null, review: { hostname: '2001:db8::7', port: 2200, username: 'builder' } },
    { revision: 5, target: 'ssh://builder:private-uri-password@build.example', port: null, review: { hostname: 'build.example' } },
  ])('shows the pending SSH destination privately at revision $revision', async ({ revision, target, port, review }) => {
    const input = RemoteHostSaveActionInputV1Schema.parse({
      expectedRevision: revision,
      host: { id: 'host-a', name: 'Build computer', createdAt: 1, updatedAt: 2, lastUsedAt: null, ssh: {
        target, port, authMode: 'password',
        passwordSecretRef: formatSharedSavedSecretRefV1('private-resource'),
        identityPrivateKeySecretRef: formatSharedSavedSecretRefV1('private-key-resource'),
      } },
      savedSecretResources: [{
        resourceId: 'private-resource', displayName: 'SSH password', encryptionMode: 'plain', kind: 'password',
        storedContent: { t: 'plain', v: { v: 1, name: 'SSH password', kind: 'password', value: 'private-password' } },
      }],
    });
    const actionId = 'remote_hosts.save';
    const prepared = await prepareApprovalRequest({ deps: {}, actionId, input, actionArgs: input, context: { surface: 'cli' } });
    if (!prepared || !('preview' in prepared)) throw new Error('Expected a pending approval preview');
    expect(prepared.actionArgs).toEqual({ hostId: 'host-a' });
    expect(prepared.preview).toHaveProperty('actionArgs', { hostId: 'host-a', name: 'Build computer', ...review });
    expect(JSON.stringify(prepared)).not.toMatch(/private-resource|private-key-resource|private-password|private-uri-password/);
    const fields = describeApprovalActionFields({ actionId, ...prepared });
    expect(fields.unrepresentable).toBeNull();
    expect(fields.rows.map(({ title, value }) => ({ title, value }))).toEqual([
      { title: 'Name', value: 'Build computer' },
      { title: 'Hostname', value: review.hostname },
      ...(review.port === undefined ? [] : [{ title: 'Port', value: String(review.port) }]),
      ...(review.username === undefined ? [] : [{ title: 'Username', value: review.username }]),
    ]);
  });

  it('redacts credential selections and remote addresses from shared observations', () => {
    const spec = listActionSpecs().find(spec => String(spec.id) === 'remote_hosts.credential.change');
    expect(spec).toBeDefined();
    expect(spec?.safety).toBe('danger');
    const input = { hostId: 'host-a', expectedRevision: 4, credential: { kind: 'password',
      resourceId: 'private-resource', expectedResourceRevision: 2 } };
    expect(spec?.inputSchema.safeParse(input).success).toBe(true);
    expect(spec?.inputSchema.safeParse({ ...input, credential: { kind: 'password', value: 'raw-secret' } }).success).toBe(false);
    expect(JSON.stringify(spec?.projectObservationInput?.({ ...input, ssh: { target: 'private-host' } })))
      .not.toContain('private-');
    const save = listActionSpecs().find(spec => String(spec.id) === 'remote_hosts.save');
    expect(save?.approvalInputCustody).toBe('live_only');
    expect(JSON.stringify(save?.projectObservationInput?.({ host: { id: 'host-a' }, expectedRevision: 4,
      savedSecretResources: [{ storedContent: { t: 'plain', v: { value: 'private-password' } } }],
    }))).not.toContain('private-password');
  });
});
