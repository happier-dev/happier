import type { FastifyRequest } from 'fastify';
import { expect, it } from 'vitest';

import type { ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';

import { readExternalActionRequestPrincipal } from './requestPrincipal';

const target = { kind: 'machine', machineId: 'owner-machine' } as const;
const clientActionBinding = { pluginId: 'com.acme.design', pluginVersion: '1.2.3', contributionLocalId: 'read',
  occurrenceId: 'requester-account' };
const envelopeFor = (pluginInvocation: ExternalActionRequestEnvelope['pluginInvocation']) => ({
  v: 1, requestId: 'session-child', target, input: { action: { pluginId: 'com.acme.design', localId: 'repo-read' } },
  pluginInvocation,
}) as ExternalActionRequestEnvelope;
const sessionActionOrigin = { v: 1, caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
  sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'session-child' } as const;
const request = { userId: 'requester', authTokenKind: 'terminal', authTokenLegacy: false, authTokenEpoch: 1,
  authAuthority: 'account_automation' } as unknown as FastifyRequest;

it('lets only a Session’s own plugin child propose through its Session proof', () => {
  const child = envelopeFor({ kind: 'clientPluginAction', clientActionBinding });
  expect(readExternalActionRequestPrincipal(request, 'action.invoke', { envelope: child, sessionActionOrigin }))
    .toMatchObject({ accountId: 'requester', authentication: { kind: 'terminal', tokenEpoch: 1 } });

  // The same claim from a Workflow, from a mounted surface, or without a Session origin still narrows only an Account root.
  expect(readExternalActionRequestPrincipal(request, 'action.invoke', { envelope: child, sessionActionOrigin,
    workflowActionOrigin: { v: 1 } as never })).toBeNull();
  expect(readExternalActionRequestPrincipal(request, 'action.invoke', { sessionActionOrigin,
    envelope: envelopeFor({ kind: 'mountedPluginSurface', mountedBinding: clientActionBinding } as never) })).toBeNull();
  expect(readExternalActionRequestPrincipal(request, 'action.invoke', { envelope: child })).toBeNull();
});
