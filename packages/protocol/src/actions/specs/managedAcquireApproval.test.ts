import { describe, expect, it } from 'vitest';
import { MANAGED_MACHINE_ACTION_SPECS } from './managedMachines.js';
import { formatManagedAcquireReviewLine } from './managedAcquireApproval.js';
import { describeApprovalActionFields, projectApprovalReviewInput } from '../actionApprovalPresentation.js';
import { getActionSpec } from '../actionSpecs.js';
import type { ManagedMachineEnrollmentIdentityV1 } from '../../machines/managed/enrollmentIdentityV1.js';
import { describeManagedSize, describeRetention } from '../../machines/managed/configurationPresentation.js';
import { ManagedAdmissionComputeInputV1Schema } from '../../machines/managed/actionsV1.js';

describe('managed acquire review', () => {
  it('retains the workspace attach variant in the exact admission input', () => {
    const selection = { kind: 'one-off', homeId: 'home',
      controller: { machineId: 'controller', installationId: 'installed' },
      launch: { provider: { pluginId: 'happier.machine.coder', localId: 'coder' }, schemaVersion: 1,
        name: 'Attached workspace', choices: { existingWorkspaceId: 'my-coder-workspace' } },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, attachWorkspace: true };
    const input = { selection, enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } };
    expect(ManagedAdmissionComputeInputV1Schema.parse(input)).toEqual(input);
    expect(ManagedAdmissionComputeInputV1Schema.safeParse({ ...input, preparedAttachment: { resource: {} } }).success).toBe(false);
  });

  it('discloses the helper attachment and wake setting in pending and retained approval', () => {
    const spec = getActionSpec('machines.managed.acquire');
    const input = spec.inputSchema.parse({
      selection: { kind: 'one-off', homeId: 'home',
        controller: { machineId: 'controller', installationId: 'installed' },
        launch: { provider: { pluginId: 'happier.machine.coder', localId: 'coder' }, schemaVersion: 1,
          name: 'API Development', choices: { existingWorkspaceId: 'my-coder-workspace' } },
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false, attachWorkspace: true },
      enrollmentIdentity: { kind: 'existingUser', role: 'adopted' },
    });
    for (const [status, actionArgs] of [['pending', input], ['executed', projectApprovalReviewInput(spec, input)]] as const) {
      const { rows, unrepresentable } = describeApprovalActionFields({ actionId: spec.id, actionArgs, status });
      expect(unrepresentable).toBeNull();
      expect(rows).toContainEqual(expect.objectContaining({ path: 'wakeOnAcceptedMessage', valueFormat: 'boolean' }));
      expect(rows).toContainEqual(expect.objectContaining({ path: 'lifetime', value: describeRetention({ kind: 'until-delete' }) }));
      expect(rows).toContainEqual(expect.objectContaining({ path: 'workspaceAttachment', value: expect.stringContaining('~/.happier') }));
      expect(rows.some(row => row.path.startsWith('enrollmentIdentity'))).toBe(false);
    }
    expect(projectApprovalReviewInput(spec, input)).toMatchObject({ wakeOnAcceptedMessage: false });
  });

  it('names the selected Session-end Delete in pending and retained approval', () => {
    const spec = getActionSpec('machines.managed.acquire');
    const input = spec.inputSchema.parse({
      selection: { kind: 'one-off', homeId: 'home',
        launch: { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1,
          name: 'Session machine', choices: {} },
        retention: { kind: 'unused', effect: 'delete', afterMs: 3_600_000 }, wakeOnAcceptedMessage: false },
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      creationScopeRetention: { effect: 'delete' },
    });
    for (const [status, actionArgs] of [['pending', input], ['executed', projectApprovalReviewInput(spec, input)]] as const) {
      const review = describeApprovalActionFields({ actionId: spec.id, actionArgs, status });
      expect(review.unrepresentable).toBeNull();
      expect(review.rows).toContainEqual(expect.objectContaining({ path: 'lifetime', value: expect.stringContaining('Delete') }));
      expect(review.rows).toContainEqual(expect.objectContaining({ path: 'creationScopeRetention', value: 'Delete' }));
    }
  });

  it('reads the reviewed local Lima configuration without raw native records, in pending and retained review', () => {
    const spec = getActionSpec('machines.managed.acquire');
    const launch = { provider: { pluginId: 'happier.machine.lima', localId: 'lima' }, schemaVersion: 1,
      name: 'Build machine', choices: { cpus: 4, memoryGiB: 4, diskGiB: 100 } };
    const nativeFacts = { size: { id: '4/4/100', title: { key: 'machineLima.presentation.customSize', fallback: 'Custom size' },
      cpuCores: 4, memoryBytes: 4 * 1024 ** 3, diskBytes: 100 * 1024 ** 3 },
      image: { id: 'https://images.example/ubuntu.img', title: 'Ubuntu 26.04' } };
    const input = spec.inputSchema.parse({ selection: { kind: 'one-off', homeId: 'home', launch,
      retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true },
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      reviewedFacts: { launch, optionStatus: 'current', prerequisites: [],
        billing: { location: 'local', stoppedBilling: 'not-billed' },
        nativeFacts,
        retentionCapabilities: { supportedIntents: ['start', 'stop', 'delete'] },
        retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true },
    });
    for (const [status, actionArgs] of [['pending', input], ['executed', projectApprovalReviewInput(spec, input)]] as const) {
      const projection = describeApprovalActionFields({ actionId: spec.id, actionArgs, status });
      expect(projection.unrepresentable).toBeNull();
      expect(projection.rows).toContainEqual(expect.objectContaining({ path: 'price', value: 'No bill' }));
      const reading = projection.rows.map(row => row.kind === 'value' ? row.value : '').join('\n').replaceAll('\u00a0', ' ');
      expect(projection.rows).toContainEqual(expect.objectContaining({ path: 'nativeFacts',
        value: expect.stringContaining(describeManagedSize('Custom size', nativeFacts.size)) }));
      for (const fact of ['Custom size', '4 vCPU', '4 GiB', '100 GiB', 'Ubuntu 26.04', '1 h']) expect(reading).toContain(fact);
      for (const raw of ['3600000', '4294967296', '107374182400', 'machineLima.presentation', 'https://images.example', 'billed directly']) {
        expect(reading).not.toContain(raw);
      }
      expect(projection.rows.find(row => row.path === 'nativeFacts')).not.toHaveProperty('entries');
      // The fact line names the kind; the provider id stays in Details, never as its own field row.
      expect(projection.rows.find(row => row.path === 'provider')).toEqual(expect.objectContaining({
        value: 'happier.machine.lima', technical: true }));
      // The Ask's title already names the machine; its name is a Details fact, not a second row.
      expect(projection.rows.find(row => row.path === 'name')).toEqual(expect.objectContaining({
        value: 'Build machine', technical: true }));
    }
    expect(spec.approvalPresentation?.summary(input)).toContain('No bill');
    expect(spec.approvalPresentation?.summary(input)).toContain('1 h');
    // Already recorded approvals carried the native record, before this presentation changed.
    const retained = projectApprovalReviewInput(spec, input);
    if (!retained || typeof retained !== 'object') throw new Error('Missing retained review');
    const legacy = { ...retained, nativeFacts };
    const history = describeApprovalActionFields({ actionId: spec.id, actionArgs: legacy, status: 'executed' });
    expect(history.unrepresentable).toBeNull();
    expect(history.rows).toContainEqual(expect.objectContaining({ path: 'nativeFacts', value: expect.stringContaining('Ubuntu 26.04') }));
    expect(history.rows).toContainEqual(expect.objectContaining({ path: 'nativeFacts',
      value: expect.stringContaining(describeManagedSize('Custom size', nativeFacts.size)) }));
    expect(history.rows.find(row => row.path === 'nativeFacts')).not.toHaveProperty('entries');
  });

  it.each([
    [{ kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'preauthorized' },
      ['Runs as a dedicated user on the machine', 'Setup asks for a separate Linux user for each person\'s agents.'], 'approvalServer'],
    [{ kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'deployTarget', adminAccessAtCreation: 'ask', administrator: { username: 'maintainer' } },
      ['Runs as a dedicated user on the machine', 'Setup asks for a separate Linux user for each person\'s agents.'], 'approvalDeployTarget'],
    [{ kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'none' },
      ['Runs as a dedicated user on the machine', 'Setup asks for a separate Linux user for each person\'s agents.'], 'approvalServer'],
    [{ kind: 'existingUser', role: 'personal' }, ['Runs as your existing account on your personal machine'], 'approvalPersonal'],
    [{ kind: 'existingUser', role: 'adopted' }, ['Runs as the existing account on the adopted machine'], 'approvalAdopted'],
    [{ kind: 'guestProcess', role: 'sandbox' }, ['Runs as a process inside the sandbox'], 'approvalSandbox'],
  ] satisfies [ManagedMachineEnrollmentIdentityV1, string[], string][])('reads the reviewed identity in words, including retained history (%j)', (enrollmentIdentity, facts, key) => {
    const spec = getActionSpec('machines.managed.acquire');
    const input = spec.inputSchema.parse({ selection: { kind: 'one-off', homeId: 'home',
      launch: { provider: { pluginId: 'machine.example', localId: 'vm' }, schemaVersion: 1, name: 'Reviewed machine', choices: {} },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true }, enrollmentIdentity });
    for (const [status, actionArgs] of [
      ['pending', input], ['executed', projectApprovalReviewInput(spec, input)],
    ] as const) {
      const projection = describeApprovalActionFields({ actionId: spec.id, actionArgs, status });
      expect(projection.unrepresentable).toBeNull();
      const rows = projection.rows.filter(row => row.path.startsWith('enrollmentIdentity'));
      const identity = rows.find(row => row.path === 'enrollmentIdentity.role');
      expect(identity).toEqual(expect.objectContaining({ kind: 'value', selectedOptions: [expect.objectContaining({
        labelKey: `managedMachines.identity.${key}`,
      })] }));
      const reading = rows.map(row => row.kind === 'value' ? row.value : '').join('\n');
      for (const fact of facts) expect(reading).toContain(fact);
      expect(reading).not.toContain(JSON.stringify(enrollmentIdentity));
      expect(rows.some(row => row.kind === 'value' && row.entries)).toBe(false);
      if (enrollmentIdentity.kind === 'dedicatedDaemonUser') {
        expect(rows).toContainEqual(expect.objectContaining({ path: 'enrollmentIdentity.username', value: 'happier' }));
        expect(rows).toContainEqual(expect.objectContaining({ path: 'enrollmentIdentity.adminAccessAtCreation',
          value: { ask: 'Ask each time', none: 'None', preauthorized: 'Preauthorized' }[enrollmentIdentity.adminAccessAtCreation] }));
        if (enrollmentIdentity.administrator) expect(rows).toContainEqual(expect.objectContaining({
          path: 'enrollmentIdentity.administrator.username', value: 'maintainer',
        }));
      }
    }
  });

  it('renders an opaque preset approval from structural fields without reading sealed enrollment or review facts', () => {
    const spec = MANAGED_MACHINE_ACTION_SPECS.find(candidate => candidate.id === 'machines.managed.acquire');
    if (!spec) throw new Error('Missing managed acquire Action');
    const input = spec.inputSchema.parse({ selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 1 },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      presetContentOverride: { content: { t: 'plain', v: {
        enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'preauthorized' },
        reviewedFacts: { launch: { provider: { pluginId: 'private.provider', localId: 'private' }, name: 'Private machine' } },
      } } } });
    expect(spec.inputSchema.safeParse({ ...input,
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' } }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ ...input, reviewedFacts: {} }).success).toBe(false);
    const review = projectApprovalReviewInput(spec, input);
    expect(review).toMatchObject({ homeId: 'home', provider: 'the selected provider', size: 'Size unavailable', price: 'Price unavailable' });
    expect(review).not.toHaveProperty('enrollmentIdentity');
    // The access it gives is the one fact the person approves; the rest stays sealed.
    expect(review).toMatchObject({ presetAdminAccess: 'preauthorized' });
    expect(JSON.stringify(review)).not.toContain('dedicatedDaemonUser');
    expect(JSON.stringify(review)).not.toContain('private.provider');
    expect(JSON.stringify(review)).not.toContain('Private machine');
    const projection = describeApprovalActionFields({ actionId: spec.id, actionArgs: input, status: 'pending' });
    expect(projection.unrepresentable).toBeNull();
    expect(projection.rows.map(row => row.path)).not.toContain('enrollmentIdentity.role');
    expect(projection.rows.map(row => row.path)).not.toContain('nativeFacts');
    // An unknown size or price is left out of the fact line, never printed as "unavailable".
    expect(spec.approvalPresentation?.summary(input)).not.toContain('unavailable');
    expect(spec.approvalPresentation?.summary(input)).toContain('Until I delete it');
    expect(spec.approvalPresentation?.summary(input)).not.toContain('billed directly');
    // A host that can name the kind passes it; the line keeps its other facts in order.
    expect(formatManagedAcquireReviewLine(review as Parameters<typeof formatManagedAcquireReviewLine>[0], 'Lima VM on Studio Mac'))
      .toBe('Lima VM on Studio Mac · Until I delete it');
    expect(formatManagedAcquireReviewLine(review as Parameters<typeof formatManagedAcquireReviewLine>[0], null)).toBe('Until I delete it');
  });

  it('keeps omitted preset lifetime unresolved in pending and retained approvals', () => {
    const spec = getActionSpec('machines.managed.acquire');
    const input = spec.inputSchema.parse({ selection: { kind: 'preset', homeId: 'home', id: 'preset', revision: 1 } });
    const review = projectApprovalReviewInput(spec, input);
    expect(review).toMatchObject({ lifetime: 'Default lifetime pending native admission' });
    for (const [status, actionArgs] of [['pending', input], ['executed', review]] as const) {
      const projection = describeApprovalActionFields({ actionId: spec.id, actionArgs, status });
      expect(projection.unrepresentable).toBeNull();
      expect(projection.rows).toContainEqual(expect.objectContaining({ path: 'lifetime',
        value: 'Default lifetime pending native admission' }));
    }
    expect(spec.approvalPresentation?.summary(input)).toContain('Default lifetime');
  });

  it.each([
    [{ kind: 'unused', afterMs: 7200000 }, ['Native expiry', '2 h']],
    [{ kind: 'deadline', at: 1793500000000 }, ['Native expiry', 'running work may be interrupted']],
    [undefined, ['Finite provider lifetime', 'expiry unavailable']],
  ])('discloses a finite provider lifetime separately from the Keep preference (%j)', (nativeExpiry, facts) => {
    const spec = MANAGED_MACHINE_ACTION_SPECS.find(candidate => candidate.id === 'machines.managed.acquire');
    if (!spec) throw new Error('Missing managed acquire Action');
    const launch = { provider: { pluginId: 'happier.machine.vercel', localId: 'vercel' }, schemaVersion: 1,
      name: 'Sandbox', choices: {} };
    const input = spec.inputSchema.parse({ selection: { kind: 'one-off', homeId: 'home', launch,
      retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' }, wakeOnAcceptedMessage: false },
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      reviewedFacts: { launch, optionStatus: 'current', prerequisites: [],
        billing: { location: 'cloud', stoppedBilling: 'not-billed' },
        retentionCapabilities: { supportedIntents: ['stop', 'delete'], finiteOnly: true,
          ...(nativeExpiry ? { nativeExpiry } : {}) },
        retention: { kind: 'unused', afterMs: 3600000, effect: 'stop' }, wakeOnAcceptedMessage: false },
    });
    const summary = spec.approvalPresentation?.summary(input);
    expect(summary).toContain('1 h');
    expect(summary).not.toContain('milliseconds');
    for (const fact of facts) expect(summary).toContain(fact);
  });
});
