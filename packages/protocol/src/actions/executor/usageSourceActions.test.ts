import { describe, expect, it } from 'vitest';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { AccountKvCipherError, AccountKvReadUnavailableError } from '../../crypto/accountKvCipher.js';
import { createUsageSourceActionPort } from './usageSourceActions.js';
import type { UsageSourceV1 } from '../../usage/usageSources.js';
import { RPC_ERROR_CODES, RpcError } from '../../rpc/errors.js';
import { canRetainUsageReadFailure } from '../../usage/resolveUsagePageAggregation.js';

const source: UsageSourceV1 = { serverId: 'home', machineId: 'machine', sourceId: 'opaque-root',
  agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
  root: { kind: 'default', path: '/private/source' }, consent: 'disabled', status: 'found',
  coverage: 'unknown', pendingCount: 0, asOfMs: null };

describe('admitted Usage source transport', () => {
  it('restores a dismissed source in a new Action port after same-root rediscovery', async () => {
    let value: unknown = null;
    let version = -1;
    const transport = {
      read: async () => ({ value, version }),
      compareAndSet: async (next: unknown, expectedVersion: number) => {
        expect(expectedVersion).toBe(version);
        value = next;
        return { success: true as const, version: ++version };
      },
    };
    const host = { serverId: 'home', assertCurrent() {}, rpc: async () => ({ sources: [source] }),
      dismissalTransport: async () => transport };
    const input = { serverId: source.serverId, machineId: source.machineId, sourceId: source.sourceId };
    const target = { serverId: source.serverId, machineId: source.machineId };
    const context = { surface: 'cli' } as const;
    expect(await createUsageSourceActionPort(host)({ actionId: 'usage.sources.dismiss', input }, context))
      .toEqual({ status: 'dismissed' });
    const fresh = createUsageSourceActionPort(host);
    const hidden = { sources: [], dismissedSources: [source] };
    expect(await fresh({ actionId: 'usage.sources.discover', input: target }, context)).toEqual(hidden);
    expect(await fresh({ actionId: 'usage.sources.get', input: target }, context)).toEqual(hidden);
    expect(await fresh({ actionId: 'usage.sources.dismiss', input: { ...input, dismissed: false } }, context))
      .toEqual({ status: 'restored' });
    const reopened = createUsageSourceActionPort(host);
    expect(await reopened({ actionId: 'usage.sources.get', input: target }, context)).toEqual({ sources: [source] });
    expect(await fresh({ actionId: 'usage.sources.get', input }, context)).toEqual({ sources: [source] });
  });

  it('keeps the full inventory when Home cannot read source dismissals', async () => {
    const sibling: UsageSourceV1 = { ...source, sourceId: 'sibling', status: 'stopped' };
    const sources = [source, sibling];
    const port = createUsageSourceActionPort({ serverId: 'home', assertCurrent() {}, rpc: async () => ({ sources }),
      dismissalTransport: () => ({
        read: async () => { throw new AccountKvReadUnavailableError(); },
        compareAndSet: async () => { throw new Error('Discovery must not write'); },
      }),
    });
    expect(await port({ actionId: 'usage.sources.discover', input: { serverId: 'home', machineId: 'machine' } },
      { surface: 'cli' })).toEqual({ sources, dismissalReadWarning: 'usage_source_dismissals_unreadable' });
  });

  it.each([
    ['not_authenticated', createActionExecuteFailureError({ ok: false, errorCode: 'not_authenticated', error: 'Account authorization is unavailable' })],
    ['project_requester_authority_unavailable', createActionExecuteFailureError({ ok: false, errorCode: 'project_requester_authority_unavailable', error: 'Requester admission refused' })],
    ['account_stored_json_mode_mismatch', new AccountKvCipherError('account_stored_json_mode_mismatch')],
  ])('returns the dismissal refusal %s with a current Action scope', async (errorCode, error) => {
    const port = createUsageSourceActionPort({
      serverId: 'home',
      assertCurrent: context => context.signal?.throwIfAborted(),
      rpc: async () => ({ sources: [source] }),
      dismissalTransport: () => ({
        read: async () => { throw error; },
        compareAndSet: async () => { throw new Error('Discovery must not write'); },
      }),
    });
    const context = { surface: 'cli' as const, serverId: 'home', signal: new AbortController().signal };
    const input = { serverId: 'home', machineId: 'machine' };
    for (const actionId of ['usage.sources.discover', 'usage.sources.get'] as const) {
      const result = await port({ actionId, input }, context);
      expect(result).toMatchObject({ ok: false, errorCode });
      expect(result).not.toHaveProperty('sources');
    }
  });

  it('preserves the failure when the dismissal record was read but is invalid', async () => {
    const port = createUsageSourceActionPort({
      serverId: 'home',
      assertCurrent: () => {},
      rpc: async () => ({ sources: [source] }),
      dismissalTransport: () => ({
        read: async () => ({ value: { v: 1, sourceIds: 'invalid' }, version: 1 }),
        compareAndSet: async () => { throw new Error('Discovery must not write'); },
      }),
    });
    expect(await port({ actionId: 'usage.sources.discover', input: { serverId: 'home', machineId: 'machine' } },
      { surface: 'ui' })).toMatchObject({ ok: false, errorCode: 'invalid_response' });
  });

  it('requires full native inventory before any Action summary projection', async () => {
    const port = createUsageSourceActionPort({ serverId: 'home', assertCurrent() {},
      rpc: async () => ({ sources: [], summary: { sourceCount: 1, groups: [{ agent: source.agent, consent: 'disabled',
        status: 'found', coverage: 'unknown', sourceCount: 1, pendingCount: 0, sources: [{ sourceId: source.sourceId }] }] } }),
    });
    for (const actionId of ['usage.sources.discover', 'usage.sources.get'] as const) {
      expect(await port({ actionId, input: { serverId: 'home', machineId: 'machine' } }, { surface: 'agent' }))
        .toMatchObject({ ok: false, errorCode: 'usage_source_response_invalid' });
    }
  });

  it.each([RPC_ERROR_CODES.FORBIDDEN, RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED, RPC_ERROR_CODES.TEAM_AUTHENTICATION_UNAVAILABLE])(
    'preserves an actual RPC authority refusal and disallows retaining its private sources (%s)', async errorCode => {
      const port = createUsageSourceActionPort({ serverId: 'home', assertCurrent: () => {},
        rpc: async () => { throw new RpcError('Authority refused', errorCode); } });
      for (const actionId of ['usage.sources.discover', 'usage.sources.get'] as const) {
        expect(await port({ actionId, input: { serverId: 'home', machineId: 'machine' } }, { surface: 'ui' }))
          .toMatchObject({ ok: false, errorCode });
      }
      expect(canRetainUsageReadFailure(errorCode)).toBe(false);
    });

  it.each([['MACHINE_ENCRYPTION_UNAVAILABLE', 'MACHINE_ENCRYPTION_UNAVAILABLE'], ['MACHINE_RPC_UNREACHABLE', 'MACHINE_RPC_UNREACHABLE'],
    [undefined, 'usage_source_unavailable']] as const)('says why a Machine read failed and lets its last list stand (%s)', async (code, errorCode) => {
    const port = createUsageSourceActionPort({ serverId: 'home', assertCurrent: () => {},
      rpc: async () => { throw code ? new RpcError('Machine read failed', code) : new Error('Machine read failed'); } });
    expect(await port({ actionId: 'usage.sources.discover', input: { serverId: 'home', machineId: 'machine' } }, { surface: 'ui' }))
      .toMatchObject({ ok: false, errorCode });
    expect(canRetainUsageReadFailure(errorCode)).toBe(true);
  });

  it('enforces the captured Home even when invocation context omits its optional Home field', async () => {
    const transport = { serverId: 'home', assertCurrent: () => {},
      rpc: async () => ({ sources: [{ ...source, serverId: 'other' }] }) };
    const port = createUsageSourceActionPort(transport);
    expect(await port({ actionId: 'usage.sources.discover', input: { serverId: 'other', machineId: 'machine' } }, { surface: 'ui' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
  });

  it('rejects a mutation response for a different source while allowing root replacement identity', async () => {
    // Machine RPC is a genuine transport boundary; domain owners remain real.
    const port = createUsageSourceActionPort({ serverId: 'home', assertCurrent: () => {},
      rpc: async () => ({ source: { ...source, sourceId: 'other-root' } }) });
    const context = { surface: 'ui' as const, serverId: 'home' };
    const input = { serverId: 'home', machineId: 'machine', sourceId: 'opaque-root' };
    expect(await port({ actionId: 'usage.sources.stop', input }, context))
      .toMatchObject({ ok: false, errorCode: 'usage_source_mutation_outcome_unknown' });
    expect(await port({ actionId: 'usage.sources.root.set', input: { ...input, root: '/new/root' } }, context))
      .toMatchObject({ source: { sourceId: 'other-root' } });
  });

  it('rejects a retired Account read and acknowledges an applied stop without disclosing the old source card', async () => {
    const controller = new AbortController();
    const port = createUsageSourceActionPort({ serverId: 'home', assertCurrent: context => context.signal?.throwIfAborted(),
      rpc: async () => { controller.abort(); return { sources: [source] }; } });
    const context = { surface: 'ui' as const, serverId: 'home', signal: controller.signal };
    await expect(port({ actionId: 'usage.sources.get', input: { serverId: 'home', machineId: 'machine' } }, context)).rejects.toThrow();
    const stopController = new AbortController();
    const stop = createUsageSourceActionPort({ serverId: 'home', assertCurrent: context => context.signal?.throwIfAborted(),
      rpc: async () => { stopController.abort(); return { source }; } });
    expect(await stop({ actionId: 'usage.sources.stop', input: { serverId: 'home', machineId: 'machine', sourceId: source.sourceId } },
      { ...context, signal: stopController.signal })).toMatchObject({ ok: false,
        errorCode: 'usage_source_mutation_acknowledged_scope_retired', details: { mutationStatus: 'applied' } });
  });
});
