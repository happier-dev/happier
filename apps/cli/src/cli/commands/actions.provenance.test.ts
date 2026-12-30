import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec, PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_ACTION_IDS } from '@happier-dev/protocol/actions/actionSpecs';
import { handleActionsCommand } from './actions';

afterEach(() => { vi.restoreAllMocks(); process.exitCode = undefined; });

it('reports mounted plugin callers truthfully through actions get while retaining ordinary CLI Actions', async () => {
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  const executor = createActionExecutor({});
  for (const id of ['machines.list', 'sessions.external.materialize.start', ...PLUGIN_PROVENANCE_ONLY_API_EXCLUSION_ACTION_IDS] as const) {
    output = '';
    await handleActionsCommand(['get', id, '--json'], {
      readCredentialsFn: async () => ({ token: 'fixture', encryption: null, credentialProvenance: 'stored_session' }),
      createExecutorFn: () => ({ ...executor, resolveSessionTarget: async sessionId => ({ ok: true as const, sessionId }) }),
    });
    const envelope = JSON.parse(output);
    if (id === 'machines.list' || id === 'sessions.external.materialize.start') {
      expect(envelope.ok, id).toBe(true);
      expect(envelope.data.actionSpec.surfaces.cli).toBe(true);
    } else {
      expect(envelope).toMatchObject({ ok: false, error: { code: 'action_disabled', details: {
        reason: 'unsupported_surface', surface: 'cli', remedy: expect.stringContaining('host-mounted import'),
      } } });
      expect(envelope.error.details.availableSurfaces, id).not.toContain('cli');
      expect(getActionSpec(id).surfaces.cli, id).toBe(false);
      expect(getActionSpec(id).cli, id).toBeUndefined();
      process.exitCode = undefined;
    }
  }
});

it('explains the supported host-mounted import in Action invoke help without authentication', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const readCredentialsFn = vi.fn();
  await handleActionsCommand(['invoke', 'scm.reviewWorkspace.materializePrepared', '--help'], { readCredentialsFn });
  expect(log.mock.calls.flat().join('\n')).toContain('host-mounted import');
  expect(readCredentialsFn).not.toHaveBeenCalled();
});

it('prints the requested output schema in human and JSON Action discovery', async () => {
  let output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
    output += String(chunk);
    const callback = args.find(argument => typeof argument === 'function');
    if (typeof callback === 'function') callback();
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const executor = createActionExecutor({});
  const deps = {
    readCredentialsFn: async () => ({ token: 'fixture', encryption: null, credentialProvenance: 'stored_session' as const }),
    createExecutorFn: () => ({ ...executor, resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }) }),
  };
  const argv = ['get', 'machines.list', '--schema-path', '/outputSchema'];
  await handleActionsCommand([...argv, '--json'], deps);
  const envelope = JSON.parse(output);
  expect(envelope).toMatchObject({ ok: true, data: { schemaSection: { path: '/outputSchema' } } });

  output = '';
  await handleActionsCommand(argv, deps);
  expect(JSON.parse(output)).toEqual(envelope.data.schemaSection.schema);
});
