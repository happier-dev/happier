import { afterEach, describe, expect, it, vi } from 'vitest';

describe('W71 clean daemon leaf-import cold-start cost contracts', () => {
  afterEach(() => {
    vi.doUnmock('@happier-dev/protocol/actions/actionSpecs');
    vi.resetModules();
  }, 60_000);

  it('loads browser, simulator, peerMediation, workspaceFiles, and externalActions modules without monolithic @happier-dev/protocol/actions/actionSpecs', async () => {
    vi.resetModules();
    vi.doMock('@happier-dev/protocol/actions/actionSpecs', () => {
      throw new Error('daemon leaf modules must not eagerly import monolithic @happier-dev/protocol/actions/actionSpecs');
    });

    const [
      workspaceFiles,
      controlTransport,
      browserExecutor,
      browserAutomation,
      browserDiagnostics,
      browserRecording,
      simulatorExecutor,
      peerMediationExecutor,
      logsResource,
      signedRootApproval,
    ] = await Promise.all([
      import('@/daemon/agentRuntime/sessionWorkspaceFileActions'),
      import('@/daemon/browser/actions/controlTransport'),
      import('@/daemon/browser/actions/runtimeActionExecutor'),
      import('@/daemon/browser/automation/routes'),
      import('@/daemon/browser/diagnostics/actionRoutes'),
      import('@/daemon/browser/recording/actionRoutes'),
      import('@/daemon/devices/simulator/actions/runtimeActionExecutor'),
      import('@/daemon/peer/mediation/observability/runtimeActionExecutor'),
      import('@/daemon/externalActions/machineServiceLogsResource'),
      import('@/daemon/externalActions/signedRootActionApproval'),
    ]);

    expect(workspaceFiles.readControllerWorkspaceActionToolNames().length).toBeGreaterThan(0);
    expect(typeof controlTransport.createCliBrowserRuntimeActionExecutor).toBe('function');
    expect(typeof browserExecutor.createBrowserDaemonRuntimeActionExecutor).toBe('function');
    expect(typeof browserAutomation.createBrowserAutomationRoutes).toBe('function');
    expect(typeof browserDiagnostics.createBrowserDiagnosticsActionRoutes).toBe('function');
    expect(typeof browserRecording.createBrowserRecordingActionRoutes).toBe('function');
    expect(typeof simulatorExecutor.createSimulatorDaemonRuntimeActionExecutor).toBe('function');
    expect(typeof peerMediationExecutor.createPeerMediationObservabilityDaemonRuntimeActionExecutor).toBe('function');
    expect(typeof logsResource.sameMachineServiceLogsResourceInput).toBe('function');
    expect(typeof signedRootApproval.createSignedRootActionApprovalAcknowledgement).toBe('function');
  }, 90_000);
});
