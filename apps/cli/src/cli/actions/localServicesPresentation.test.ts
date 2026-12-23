import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import { LocalServiceInventorySnapshotV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { findCompiledActionCliCommandAsync, listCompiledActionCliCommandsForRootAsync } from './compiledCommands';
import { loadActionCliPresentation } from './commandPresentation';
import { composeActionCliInput, parseActionCliCommandInput } from './parseCommandInput';

describe('compiled Services command presentation', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['localServices.actions.copyUrl', ['services', 'copy-url']],
    ['localServices.actions.openPreview', ['services', 'open']],
    ['localServices.launcher.openPreview', ['services', 'launcher', 'open']],
  ] as const)('exposes %s through the canonical CLI compiler', async (actionId, path) => {
    const command = await findCompiledActionCliCommandAsync([...path]);
    expect(command?.actionId).toBe(actionId);
    expect(command?.spec.surfaces.cli).toBe(true);
  });

  it('keeps public preview clipboard presentation client-owned', async () => {
    const spec = await loadActionSpecAsync('localServices.publicPreview.copyUrl');
    if (!spec) throw new Error('Expected the public preview clipboard Action');
    expect(spec.executionPlacement).toBe('client');
    expect(spec.surfaces.rpc).toBe(false);
    expect(spec.surfaces.cli).toBe(false);
    const services = await listCompiledActionCliCommandsForRootAsync(['services']);
    expect(services.some(command => command.actionId === spec.id)).toBe(false);
  });

  it('prints the copied destination as stdout text and preserves it in the canonical JSON payload', async () => {
    const command = await findCompiledActionCliCommandAsync(['services', 'copy-url']);
    expect(command).toBeDefined();
    if (!command) return;
    const presentation = await loadActionCliPresentation(command.actionId);
    const input = {};
    const result = { v: 1, requestId: 'copy-1', action: 'copy_url', status: 'succeeded', auditEvents: [],
      destinationUrl: 'https://app.example/preview-service/machine-a/stable-web?serverId=home-a' };
    const output = captureConsoleText();
    try {
      expect(await presentation?.presentSuccess?.(result, { command, input, callerInput: input, json: false })).toBe(true);
      expect(output.text().trim()).toBe(result.destinationUrl);
      expect(await presentation?.presentSuccess?.(result, { command, input, callerInput: input, json: true })).toBe(false);
      const outputSchema = command.spec.outputSchema;
      expect(outputSchema).toBeDefined();
      if (!outputSchema) throw new Error('Expected a canonical output schema');
      expect(outputSchema.parse(result)).toEqual(result);
    } finally { output.restore(); }
  });

  it('routes local service preview creation through the Machine owner', async () => {
    const spec = await loadActionSpecAsync('localServices.actions.openPreview');
    if (!spec) throw new Error('Expected the Machine preview Action');
    expect(spec.executionPlacement).toBe('machine');
    expect(spec.surfaces.rpc).toBe(true);
  });

  it.each(['list', 'refresh'])('prints a background program without a listener in inventory %s', async (verb) => {
    const command = await findCompiledActionCliCommandAsync(['services', 'inventory', verb]);
    if (!command) throw new Error('Expected a compiled inventory command');
    const presentation = await loadActionCliPresentation(command.actionId);
    const input = { machineId: 'machine-a' };
    const program = {
      id: 'bg:session-a:terminal-a:4321', sessionId: 'session-a', terminalId: 'terminal-a',
      workspacePath: '/accepted', pid: 4321, command: 'worker --jobs', label: 'Worker', status: 'running', ports: [],
    };
    const snapshot = LocalServiceInventorySnapshotV1Schema.parse({
      v: 1, machineId: 'machine-a', generatedAt: 1, refreshState: 'idle', entries: [], backgroundPrograms: [program],
    });
    const output = captureConsoleText();
    try {
      expect(await presentation?.presentSuccess?.(snapshot, { command, input, callerInput: input, json: false })).toBe(true);
      expect(output.text()).toContain(program.label);
      expect(output.text()).toContain(program.id);
      expect(output.text()).not.toContain('No detected services');
    } finally { output.restore(); }
  });

  it.each([
    { refreshState: 'error', code: 'native_scan_failed', state: 'error' },
    { refreshState: 'idle', code: 'local_services_inventory_disabled', state: 'disabled' },
    { refreshState: 'error', code: 'local_services_inventory_probe_failed', state: 'unknown' },
  ])('shows $state and its reason instead of an empty inventory', async ({ refreshState, code, state }) => {
    const command = await findCompiledActionCliCommandAsync(['services', 'inventory', 'list']);
    if (!command) throw new Error('Expected a compiled inventory command');
    const presentation = await loadActionCliPresentation(command.actionId);
    const input = { machineId: 'machine-a' };
    const snapshot = LocalServiceInventorySnapshotV1Schema.parse({
      v: 1, machineId: 'machine-a', generatedAt: 1, refreshState, entries: [], backgroundPrograms: [],
      diagnostics: [{ code, message: 'Scan unavailable', severity: 'error' }],
    });
    const output = captureConsoleText();
    try {
      expect(await presentation?.presentSuccess?.(snapshot, { command, input, callerInput: input, json: false })).toBe(true);
      expect(output.text()).toContain(`Running services: ${state}`);
      expect(output.text()).toContain(code);
      expect(output.text()).toContain(snapshot.diagnostics[0].message);
      expect(output.text()).not.toContain('No detected services');
    } finally { output.restore(); }
  });

  it('keeps a successful empty inventory distinct from an unavailable scan', async () => {
    const command = await findCompiledActionCliCommandAsync(['services', 'inventory', 'refresh']);
    if (!command) throw new Error('Expected a compiled inventory command');
    const presentation = await loadActionCliPresentation(command.actionId);
    const input = { machineId: 'machine-a' };
    const snapshot = LocalServiceInventorySnapshotV1Schema.parse({
      v: 1, machineId: 'machine-a', generatedAt: 1, refreshState: 'idle', entries: [],
    });
    const output = captureConsoleText();
    try {
      expect(await presentation?.presentSuccess?.(snapshot, { command, input, callerInput: input, json: false })).toBe(true);
      expect(output.text()).toContain('No detected services');
    } finally { output.restore(); }
  });

  it('prints a program port once while retaining an unrelated listener on the same port', async () => {
    const command = await findCompiledActionCliCommandAsync(['services', 'inventory', 'list']);
    if (!command) throw new Error('Expected a compiled inventory command');
    const presentation = await loadActionCliPresentation(command.actionId);
    const input = { machineId: 'machine-a' };
    const listener = {
      id: 'program-listener', machineId: 'machine-a',
      address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' }, port: 4321, protocol: 'tcp',
      detectedAt: 1, lastSeenAt: 1, state: 'listening', source: 'detected',
      confidence: 'high', processOwnershipConfidence: 'high', workspaceAssociationConfidence: 'high',
      presentation: { displayName: 'Duplicate listener row' },
    };
    const program = {
      id: 'bg:session-a:terminal-a:1234', sessionId: 'session-a', terminalId: 'terminal-a',
      workspacePath: '/accepted', pid: 1234, command: 'worker --serve', label: 'Worker', status: 'running',
      ports: [{ port: listener.port, address: listener.address.host, addressLabel: listener.address.host,
        protocol: listener.protocol, inventoryId: listener.id }],
    };
    const snapshot = LocalServiceInventorySnapshotV1Schema.parse({
      v: 1, machineId: 'machine-a', generatedAt: 1, refreshState: 'idle', backgroundPrograms: [program],
      entries: [listener, { ...listener, id: 'unrelated-listener',
        address: { ...listener.address, host: '127.0.0.2' }, presentation: { displayName: 'Unrelated service' } }],
    });
    const output = captureConsoleText();
    try {
      expect(await presentation?.presentSuccess?.(snapshot, { command, input, callerInput: input, json: false })).toBe(true);
      const programLines = output.text().split('\n').filter(line => line.includes(program.id));
      expect(programLines).toHaveLength(1);
      expect(programLines[0]).toContain(String(listener.port));
      expect(output.text()).not.toContain('Duplicate listener row');
      expect(output.text()).toContain('Unrelated service');
      expect(output.text()).toContain('127.0.0.2:4321');
    } finally { output.restore(); }
  });

  it('renders observed running URL-less Services without inventing a waiting endpoint', async () => {
    const command = await findCompiledActionCliCommandAsync(['services', 'launcher', 'snapshot']);
    expect(command?.path).toEqual(['services', 'launcher', 'snapshot']);
    if (!command) return;
    const input = { machineId: 'machine-a', scope: 'workspace', workspaceRoot: '/accepted' };
    const presentation = await loadActionCliPresentation(command.actionId);
    const output = captureConsoleText();
    try {
      expect(await presentation?.presentSuccess?.({ v: 1, machineId: 'machine-a', updatedAt: 1, targets: [{
        id: 'web', machineId: 'machine-a', source: 'managed_service', title: 'Web', confidence: 'high',
        state: 'available', serviceState: 'running', endpointKind: 'none', readiness: 'not_reported', actions: [],
      }] }, { command, input, callerInput: input, json: false })).toBe(true);
      expect(output.text()).toContain('Web');
      expect(output.text()).toContain('running');
      expect(output.text()).toContain('machine-a');
      expect(output.text()).not.toContain('waiting');
    } finally { output.restore(); }
  });

  it.each([['stop', 'stop_managed'], ['restart', 'restart_managed']] as const)(
    'binds friendly %s to its canonical action and preserves a denied receipt', async (verb, action) => {
      const command = await findCompiledActionCliCommandAsync(['services', verb]);
      expect(command?.path).toEqual(['services', verb]);
      if (!command) return;
      const target = { kind: 'managed_service' as const, managedServiceId: 'current-instance', machineId: 'machine-a', cwd: '/accepted' };
      const confirmationNonce = createLocalServiceActionConfirmationNonceV1({ requestId: 'reviewed-control', action, target, force: false });
      const parsed = parseActionCliCommandInput(command, [...command.path, '--request-id', 'reviewed-control', '--target-json', JSON.stringify(target), '--confirmation-nonce', confirmationNonce]);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const composed = composeActionCliInput({ parsed, canonicalSchema: command.spec.inputSchema,
        wholeInputSchema: command.wholeInputSchema, callerSchema: command.callerSchema, bindInput: command.spec.cli?.bindInput,
        context: { actionId: command.actionId, invocationId: 'friendly-control' } });
      expect(composed).toMatchObject({ ok: true, input: { requestId: 'reviewed-control', action, target, confirmationNonce } });
      const presentation = await loadActionCliPresentation(command.actionId);
      expect(presentation?.classifyResult?.({ v: 1, requestId: 'reviewed-control', action, status: 'denied',
        reasonCode: 'service_unavailable', auditEvents: [] }, { actionId: command.actionId }))
        .toMatchObject({ errorCode: 'service_unavailable', details: { status: 'denied' } });
    },
  );
});
