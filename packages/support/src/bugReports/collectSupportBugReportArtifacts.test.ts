import { describe, expect, it } from 'vitest';

import { collectSupportBugReportArtifacts } from './collectSupportBugReportArtifacts';
import type { SupportReport } from '../types';

const report: SupportReport = {
  capturedAt: '2026-04-07T10:11:12.000Z',
  inventory: {
    invokedBinaryPath: '/opt/happier/bin/happier',
    invokedVersion: '1.2.3',
    nodeVersion: 'v22.0.0',
    platform: 'linux',
    installations: [
      { id: 'cli', kind: 'installation', label: 'Happier CLI', version: '1.2.3' },
    ],
    services: [
      { id: 'daemon', kind: 'daemon', label: 'Daemon', status: 'running', ring: 'stable' },
      { id: 'stack', kind: 'stack-service', label: 'Stack service', status: 'running', ring: null },
    ],
    runtimeTargets: [],
    warnings: [
      { code: 'DUPLICATE_SERVICE', title: 'Duplicate daemon services detected', severity: 'error' },
    ],
    note: 'operator note: api_key=secret-value',
  },
};

describe('collectSupportBugReportArtifacts', () => {
  it('maps support inventories to the accepted bug-report artifact kinds', () => {
    const artifacts = collectSupportBugReportArtifacts(report, {
      acceptedKinds: ['cli', 'daemon', 'stack-service', 'user-note'],
      maxArtifactBytes: 4096,
    });

    expect(artifacts.map((artifact) => artifact.sourceKind)).toEqual(['cli', 'daemon', 'stack-service', 'user-note']);
    expect(artifacts[0]?.content).toContain('Happier CLI');
    expect(artifacts[1]?.content).toContain('Daemon');
    expect(artifacts[1]?.content).not.toContain('Stack service');
    expect(artifacts[2]?.content).toContain('Stack service');
    expect(artifacts[3]?.content).not.toContain('secret-value');
    expect(artifacts[0]?.content).not.toContain('/opt/happier/bin/happier');
  });

  it('keeps folders out of uploaded IDs and still says which service uses which installation', () => {
    const stable = '/home/example-person/.happier/cli/current';
    const preview = '/home/example-person/.happier/cli-preview/current';
    const checkout = '/home/example-person/work/secret-project';
    const local: SupportReport = { ...report, inventory: { ...report.inventory,
      installations: [
        { id: `managed:stable:${stable}`, kind: 'installation', label: 'Happier CLI', path: stable },
        { id: `managed:preview:${preview}`, kind: 'installation', label: 'Happier CLI', path: preview },
      ],
      services: [
        { id: 'systemd:happier', kind: 'daemon', label: 'Daemon', linkedInstallationId: `managed:preview:${preview}` },
        { id: 'systemd:source', kind: 'daemon', label: 'Source daemon', linkedRuntimeTargetId: `source-checkout:${checkout}` },
      ],
      runtimeTargets: [{ id: `source-checkout:${checkout}`, kind: 'runtime-target', category: 'source-checkout',
        label: 'Source checkout', path: checkout, linkedServiceIds: ['systemd:source'], linkedServiceLabels: ['Source daemon'] }],
    } };
    const before = structuredClone(local);
    const artifacts = collectSupportBugReportArtifacts(local, { acceptedKinds: ['cli', 'daemon'], maxArtifactBytes: 8192 });

    const uploaded = artifacts.map((artifact) => artifact.content).join('\n');
    expect(uploaded).not.toContain('example-person');
    expect(uploaded).not.toContain('secret-project');
    const { installations } = JSON.parse(artifacts[0]!.content).inventory;
    const { services } = JSON.parse(artifacts[1]!.content);
    expect(installations[0].id).not.toBe(installations[1].id);
    expect(services[0]).toMatchObject({ id: 'systemd:happier', linkedInstallationId: installations[1].id });
    expect(services[1].linkedRuntimeTargetId).toEqual(expect.any(String));
    expect(local).toEqual(before);
  });
});
