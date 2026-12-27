import { describe, expect, it, vi } from 'vitest';
import { AxiosHeaders } from 'axios';
import axios from '@/api/client/credentialAxios';
import { createDeferred } from '@/testkit/async/deferred';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { prepareApiTokenDeploymentAccountProjection, readRequesterAccountEncryptionMaterialSnapshot } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMachinePresetContentV1Schema, openManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { isMachineIsolationPresetReference, validateMachineIsolationConfiguredSandboxes } from './isolationPolicyReferences';

describe('local isolation saved preset reference', () => {
  it('accepts an admitted local launch and rejects remote variants, another provider, and another controller', () => {
    const descriptor = MachineProvisionerContributionV1Schema.parse({ id: 'vm', title: 'Compute', icon: 'server', resourceKind: 'vm',
      schemaVersion: 1, launchSchema: { type: 'object', properties: { local: { type: 'boolean' } }, required: ['local'], additionalProperties: false },
      resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: ['linux'], browserReachable: true,
      prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['delete'] },
      actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
      sessionPlacement: { kind: 'controller-local', when: { op: 'eq', path: 'local', value: true } } });
    const entry = { provisioner: { pluginId: 'acme.compute', localId: 'vm' }, presetId: 'preset' };
    const target = { machineId: 'host', installationId: 'install', homeId: 'home' };
    const content = ManagedMachinePresetContentV1Schema.parse({ v: 1, name: 'Sandbox',
      launch: { provider: entry.provisioner, schemaVersion: 1, name: 'Sandbox', choices: { local: true } } });
    const opened = openManagedMachinePresetContentV1({ presetId: entry.presetId, mode: 'plain', content: { t: 'plain', v: content } });
    if (!opened?.launch) throw new Error('Preset fixture must open');
    const preset = { id: entry.presetId, homeId: target.homeId, controller: { machineId: target.machineId, installationId: target.installationId } };
    expect(isMachineIsolationPresetReference({ entry, target, preset, launch: opened.launch, descriptor })).toBe(true);
    expect(isMachineIsolationPresetReference({ entry, target, preset, launch: { ...opened.launch, choices: { local: false } }, descriptor })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset, launch: { ...opened.launch, choices: { local: true, undeclared: true } }, descriptor })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset, launch: { ...opened.launch, provider: { ...entry.provisioner, pluginId: 'other.compute' } }, descriptor })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset: { ...preset, controller: { ...preset.controller, machineId: 'other' } }, launch: opened.launch, descriptor })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset: { ...preset, homeId: 'other-home' }, launch: opened.launch, descriptor })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset: { ...preset, id: 'other-preset' }, launch: opened.launch, descriptor })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset, launch: opened.launch, descriptor: null })).toBe(false);
    expect(isMachineIsolationPresetReference({ entry, target, preset: { ...preset, controller: undefined }, launch: opened.launch, descriptor })).toBe(true);
  });
  it.each(['guest-personal', 'team', 'plain', 'requester-e2ee', 'requester-root-only', 'owner-e2ee-locked', 'network-unavailable', 'parallel', 'ordered-refusal'] as const)(
    'opens configured references through the Account boundary (%s)', async scenario => {
    const identity = { pluginId: 'test.local', localId: 'vm' };
    const descriptor = MachineProvisionerContributionV1Schema.parse({ id: identity.localId, title: 'Local', icon: 'server', resourceKind: 'vm',
      schemaVersion: 1, launchSchema: { type: 'object', properties: {}, additionalProperties: false },
      resourceSchema: { type: 'object', properties: {}, additionalProperties: false }, platforms: [process.platform], browserReachable: true,
      prerequisites: [], billing: { location: 'local', stoppedBilling: 'not-billed' }, retention: { supportedIntents: ['delete'] },
      actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' },
      sessionPlacement: { kind: 'controller-local' } });
    const rootOnly = scenario === 'requester-root-only';
    const contentRoot = new Uint8Array(32).fill(17);
    const tokenId = '00000000-0000-4000-8000-000000000001';
    const grant = { ...API_TOKEN_FULL_GRANT_V1,
      oauth: { resource: 'https://home.test/mcp', scope: 'mcp:tools', encryptedContent: 'via_home' as const } };
    const accountAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-root', binding: {
      serverIdentityId: 'home', accountId: 'requester', principalId: 'principal', credentialId: tokenId,
      grant: rootOnly ? { ...grant, oauth: { ...grant.oauth,
        encryptedContentProof: createRemoteAssistantConsentProofV2({
          accountContentRoot: contentRoot, serverIdentityId: 'home', accountId: 'requester', tokenId, grant }),
      } } : API_TOKEN_FULL_GRANT_V1, machineId: 'host', custodianAccountId: rootOnly || scenario === 'owner-e2ee-locked' ? 'requester' : 'owner', installationId: 'install',
      ...(rootOnly ? { homeMcp: true, accountEncryptionMode: 'e2ee' } : {}),
      actionId: 'machines.isolation.set', requestId: 'save', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'host' } } });
    Object.defineProperty(accountAuthorization, 'requesterHttpProjection', { value: { accountId: 'requester', serverId: 'home', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://home.test', isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }) } });
    const custodianAccountId = accountAuthorization.binding.custodianAccountId;
    const target = { homeId: 'home', machineId: 'host', installationId: 'install', custodianAccountId };
    const preset = { id: 'preset', homeId: 'home', revision: 1, owner: scenario === 'team'
      ? { kind: 'team', teamId: 'team' }
      : { kind: 'account', accountId: scenario === 'guest-personal' ? 'requester' : custodianAccountId },
      contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Local', launch: { provider: identity, schemaVersion: 1, name: 'Local', choices: {} } } }, recipients: [] };
    // HTTP is the genuine boundary; the admitted registry, content opener and placement decision stay real.
    const network = vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() },
      data: { kind: 'found', preset } });
    const currentness = vi.spyOn(axios, 'get');
    const local = { provisioner: identity, presetId: 'preset' };
    const validate = (entries: Record<string, typeof local> = { local }) => validateMachineIsolationConfiguredSandboxes({ entries, target,
      runtime: { serverId: 'home', machineId: 'host', accountId: 'requester', serverHttpBaseUrl: 'https://home.test',
        accountAuthorization, isCurrent: async () => true }, provisioners: [{ identity, definition: descriptor }], signal: new AbortController().signal });
    try {
      if (scenario === 'parallel' || scenario === 'ordered-refusal') {
        const first = createDeferred();
        const second = createDeferred();
        network.mockImplementation(async (_url, body) => {
          const id = readCapturedField(body, 'id');
          const isFirst = id === 'preset';
          await (isFirst ? first.promise : second.promise);
          if (!isFirst && scenario === 'ordered-refusal') throw new Error('HTTP transport unavailable');
          return { status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() },
            data: isFirst && scenario === 'ordered-refusal' ? { kind: 'refused', code: 'preset_not_found' }
              : { kind: 'found', preset: { ...preset, id } } };
        });
        const pending = validate({ local, duplicate: local, other: { ...local, presetId: 'other' } });
        try {
          await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(2));
          expect(network.mock.calls.map(([, body]) => body)).toEqual(expect.arrayContaining([
            { homeId: 'home', id: 'preset' }, { homeId: 'home', id: 'other' },
          ]));
        } finally {
          second.resolve();
          await Promise.resolve();
          first.resolve();
          await pending;
        }
        expect(await pending).toBe(scenario === 'parallel' ? 'valid' : 'invalid');
        expect(network).toHaveBeenCalledTimes(2);
        return;
      }
      if (rootOnly) {
        const custody = await prepareApiTokenDeploymentAccountProjection(accountAuthorization, undefined, {
          resolveEncryption: async () => ({ serverIdentityId: 'home', material: { type: 'contentRoot', contentRoot },
            accountContentEncryption: { type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32).fill(18) },
            resolveAuthenticatedOwnAccountId: async () => 'requester' }),
        });
        try {
          expect(readRequesterAccountEncryptionMaterialSnapshot(accountAuthorization)?.material.type).toBe('contentRoot');
          await expect(validate()).resolves.toBe('valid');
          network.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() },
            data: { kind: 'found', preset: { ...preset, contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(40, 7).toString('base64') } } } });
          await expect(validate()).resolves.toBe('unavailable');
        } finally { custody?.dispose(); }
        return;
      }
      if (scenario === 'requester-e2ee' || scenario === 'owner-e2ee-locked') network.mockResolvedValue({ status: 200,
        statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() }, data: { kind: 'found', preset: { ...preset,
          contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(40, 7).toString('base64') } } } });
      if (scenario === 'network-unavailable') network.mockRejectedValue(new Error('HTTP transport unavailable'));
      if (scenario === 'owner-e2ee-locked') {
        // The Home confirms the encrypted Account; this computer holds none of its keys.
        currentness.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, config: { headers: new AxiosHeaders() },
          data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) });
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
        expect(await validateMachineIsolationConfiguredSandboxes({ entries: { local: { provisioner: identity, presetId: 'preset' } }, target,
          runtime: { serverId: 'home', machineId: 'host', accountId: 'requester', serverHttpBaseUrl: 'https://home.test',
            credentials: { token, encryption: null }, isCurrent: async () => true }, provisioners: [{ identity, definition: descriptor }],
          signal: new AbortController().signal })).toBe('locked');
      } else expect(await validate()).toBe(scenario === 'plain' ? 'valid'
        : scenario === 'guest-personal' || scenario === 'team' ? 'presetNotOwnedByMachineOwner' : 'unavailable');
    } finally { network.mockRestore(); currentness.mockRestore(); }
  });
});
