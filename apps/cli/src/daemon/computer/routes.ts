import type { RecordingStorageOwner } from '../recording/service';
import { COMPUTER_RECORDING_ACTION_IDS_V1, isComputerRecordingActionIdV1, isComputerRecoveryActionIdV1, isComputerVoiceShareActionId } from '@happier-dev/protocol/actions/actionIds';
import { COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS, COMPUTER_RUNTIME_ACTION_SPEC_FAMILY } from '@happier-dev/protocol/actions/specs/computer';
import { createComputerRecording, type ComputerRecordingOptions, type ComputerRecordingActionInput } from './recording';
import { ComputerInputRequestV1Schema, ComputerTargetRequestV1Schema, ComputerTargetsListRequestV1Schema, ComputerTargetSelectRequestV1Schema, ComputerOpenSettingsRequestV1Schema, computerSourceIdentityKeyV1, resolveComputerAccess } from '@happier-dev/protocol/computer/v1';
import type { ComputerTargetV1, RuntimeActionExecute, RuntimeActionIdV1 } from '@happier-dev/protocol';
import type { MachineLiveStreamCaptureRegistry, MachineLiveStreamRegisteredCaptureSource } from '../peer/mediation/stream/captureRegistry';
import { computerTargetKey, createComputerCaptureSource, isComputerTargetLossReason, type ComputerCaptureSource, type ComputerTargetLossReason } from './source';
import { ComputerDriverError, createManagedComputerDriver, resolveComputerDisplayId } from './driver/managedComputerDriver';
import { createSessionImageMediaWriter } from '@/session/media/createSessionImageMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { configuration } from '@/configuration';
import { openComputerPrivacySettings } from './privacySettings';
import { createComputerDesktop } from './desktop';
import type { ComputerProviderIdV1, ComputerSourceIdentityV1, ComputerUseSettingsV1 } from '@happier-dev/protocol/computer/v1';
import { ComputerProviderUnavailableError, resolveComputerProvider, resolveComputerProviderId } from './driver/provider';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { computerNativeFailure } from './failure';
import { resolveComputerRequesterScope, type ComputerRequesterHost, type ComputerRequesterScope } from './requester';
import { prepareMemberComputerRuntime, type MemberComputerRuntime } from './memberRuntime';
import { ComputerClipboardWriteRequestV1Schema } from '@happier-dev/protocol/computer/v1';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

/** Host-private scope: the personal RPC cannot select the custodian desktop. */
export type ComputerActionContext = RpcActionExecutorContext & Readonly<{ ownDesktopOnly?: true }>;

export type ComputerRoutes = Readonly<{
  recordingStorage: RecordingStorageOwner;
  dispatch(actionId: RuntimeActionIdV1, input: unknown, context: ComputerActionContext, hostInternal?: true): Promise<Awaited<ReturnType<RuntimeActionExecute>>>;
  admitSourceViewing(input: Readonly<{ sourceId: string; streamFamily: string }>, context: ComputerActionContext): Promise<
    Readonly<{ ok: true; source: MachineLiveStreamRegisteredCaptureSource; homeServerIdentityId: string }>
    | Readonly<{ ok: false; reasonCode: string; failureCause?: ActionFailureCauseV1 }>>;
  closeSession(sessionId: string): Promise<void>;
  /** Machine access loss: a withdrawn person's selections stop holding this Machine's displays. */
  releaseRequesterSelections(input: Readonly<{ requesterAccountId: string; remainingRole?: 'use' }>): Promise<Readonly<{ kind: 'settled' }>>;
  /** Non-custodians holding a selection here, for the Home's reconnect access-loss census. */
  readRequesterAccountIds(): readonly string[];
  dispose(): Promise<void>;
}>;

export function createComputerRoutes(input: Readonly<{machineId: string; machineDisplayName?: string; registry: MachineLiveStreamCaptureRegistry; executablePath?: string;
  recording?: ComputerRecordingOptions;
  resolveProviderSettings?: () => ComputerUseSettingsV1;
  requesterHost?: ComputerRequesterHost;
  /** Default X11 connection; the driver owner resolves native Windows/macOS/Wayland defaults. */
  defaultDisplayId?: string}>): ComputerRoutes {
  const writer = createSessionImageMediaWriter({ workingDirectory: configuration.happyHomeDir, storage: 'daemon',
    pathAllowanceRegistry: createTransferPathAllowanceRegistry() });
  const recording = createComputerRecording({ machineId: input.machineId, registry: input.registry, options: input.recording });
  const closeSource = (source: ComputerCaptureSource, reason?: ComputerTargetLossReason) =>
    source.close(reason, recording.closeSource);
  const failure = (code: string, message = code) => ({ ok: false, errorCode: code, error: message } as const);
  const findSelected = (sourceIdentity: ComputerSourceIdentityV1, provider: ComputerProviderIdV1, desktopKey?: string) => input.registry.list()
    .find(entry => entry.computer && computerSourceIdentityKeyV1(entry.computer.sourceIdentity) === computerSourceIdentityKeyV1(sourceIdentity) && entry.computer.provider === provider
      && entry.computer.desktopKey === desktopKey)?.computer;
  const desktop = createComputerDesktop();
  const lifetime = new AbortController();
  const personalDesktops = new Map<string, Promise<MemberComputerRuntime>>();
  const personalDesktop = (scope: Extract<ComputerRequesterScope, { kind: 'personal' }>) => {
    let pending = personalDesktops.get(scope.key);
    if (!pending) {
      if (!input.requesterHost) throw new ComputerDriverError('agent_isolation_unavailable');
      pending = prepareMemberComputerRuntime({ identity: scope.identity, placement: scope.placement,
        prepareNativeOperation: input.requesterHost.prepareNativeOperation,
        agentIsolation: input.requesterHost.agentIsolation, signal: lifetime.signal });
      personalDesktops.set(scope.key, pending);
      const created = pending;
      void pending.catch(() => { if (personalDesktops.get(scope.key) === created) personalDesktops.delete(scope.key); });
    }
    return pending;
  };
  const resolveOwnerConnection = async (requestedDisplayId?: string): Promise<Readonly<{
    displayId: string; environment?: Readonly<Record<string, string>>;
  }>> => {
    const current = desktop.current();
    const displayId = resolveComputerDisplayId(requestedDisplayId, input.defaultDisplayId) ?? current?.displayId;
    if (!displayId && process.platform === 'linux') return await desktop.ensure();
    if (!displayId) throw new ComputerDriverError('computer_display_unavailable');
    if (current && displayId.replace(/\.0$/, '') === current.displayId) {
      return { ...await desktop.ensure(), displayId };
    }
    return { displayId };
  };
  const inputDisplayKey = (displayId: string) => {
    // X11 :N and :N.0 address the same screen. Wire source identities stay exact,
    // but aliases cannot admit a second controller for the same physical input.
    const x11 = process.platform === 'linux' ? /^:(\d+)(?:\.(\d+))?$/.exec(displayId) : null;
    const wayland = process.platform === 'linux' ? process.env.WAYLAND_DISPLAY?.trim() : undefined;
    const inheritedX11 = wayland ? /^:(\d+)(?:\.(\d+))?$/.exec(process.env.DISPLAY ?? '') : null;
    // The inherited XWayland connection belongs to this same compositor.
    // Explicit unrelated X11 desktops (for example Xvfb) stay independent.
    if (x11 && inheritedX11 && Number(x11[1]) === Number(inheritedX11[1])
      && Number(x11[2] ?? 0) === Number(inheritedX11[2] ?? 0)) return wayland;
    return x11 ? JSON.stringify([Number(x11[1]), Number(x11[2] ?? 0)]) : displayId;
  };
  const conflictingSelection = (sourceIdentity: ComputerSourceIdentityV1, provider: ComputerProviderIdV1, target: ComputerTargetV1) => input.registry.list()
    .some(entry => entry.computer && computerSourceIdentityKeyV1(entry.computer.sourceIdentity) !== computerSourceIdentityKeyV1(sourceIdentity)
      && inputDisplayKey(entry.computer.target.displayId) === inputDisplayKey(target.displayId)
      && (entry.computer.provider !== provider || entry.computer.target.kind === 'display' || target.kind === 'display'
        || (entry.computer.target.pid === target.pid && entry.computer.target.windowId === target.windowId)));
  const selectionFor = (sourceIdentity: ComputerSourceIdentityV1, provider: ComputerProviderIdV1, desktopKey?: string) => {
    const source = findSelected(sourceIdentity, provider, desktopKey);
    const capture = source?.captureMedia();
    return { provider, consentGranted: source?.consentGranted() ?? false,
      approvalDisplay: { machineDisplayName: input.machineDisplayName ?? input.machineId,
        requiresTargetSelection: !source,
        ...(source ? { target: { kind: source.target.kind, title: source.title }, access: source.access,
          ...(source.appName ? { appName: source.appName } : {}),
          ...capture } : {}) },
      ...(source ? { selectedTarget: source.target, sourceId: source.sourceId, access: source.access } : {}) };
  };
  const closeSources = async (matches: (source: ComputerCaptureSource) => boolean, endCapture = recording.closeSource) => {
    await Promise.all(input.registry.list().filter(entry => entry.computer && matches(entry.computer)).map(async entry => {
      await entry.computer!.close(undefined, endCapture);
      // Source close proves process retirement; prior input remains historically unknown.
      if (input.registry.list().some(current => current.computer === entry.computer)) {
        input.registry.unregister(entry.sourceId);
      }
    }));
  };
  const closeSession = (sessionId?: string) => closeSources(source => !sessionId
    || source.sourceIdentity.kind === 'session' && source.sourceIdentity.sessionId === sessionId);
  return {
    recordingStorage: recording.service,
    async admitSourceViewing(request, context) {
      try {
        context.signal?.throwIfAborted();
        const scope = await resolveComputerRequesterScope({ machineId: input.machineId, host: input.requesterHost, context });
        const resolved = input.registry.resolve(request);
        if (!resolved.ok) return { ok: false, reasonCode: resolved.diagnostic.reasonCode };
        const computer = resolved.source.computer;
        if (!computer || computer.desktopKey !== (scope.kind === 'personal' ? scope.key : undefined)
          || (computer.sourceIdentity.kind === 'machine-person' && computer.sourceIdentity.personId !== scope.requesterAccountId)) {
          return { ok: false, reasonCode: 'capture_source_denied' };
        }
        const homeServerIdentityId = scope.kind === 'personal' ? scope.homeServerIdentityId
          : await input.requesterHost?.readHomeServerIdentityId(context.signal);
        if (!homeServerIdentityId) return { ok: false, reasonCode: 'capture_source_unavailable' };
        return { ok: true, source: resolved.source, homeServerIdentityId };
      } catch (error) {
        context.signal?.throwIfAborted();
        const nativeFailure = computerNativeFailure(error, 'computer.source.view');
        return { ok: false, reasonCode: nativeFailure.errorCode === 'access_denied' ? 'capture_source_denied' : nativeFailure.errorCode,
          failureCause: nativeFailure.failureCause };
      }
    },
    async dispatch(actionId, rawInput, context, hostInternal) {
      const sessionId = context.defaultSessionId;
      const privateSelectionRead = (hostInternal === true || context.surface === 'ui') && actionId === 'computer.target.get';
      const standaloneVoice = !sessionId && context.authority === 'account_automation'
        && (context.surface === 'voice' || privateSelectionRead) && context.machineAdmission !== undefined;
      if (!context.authority || (!sessionId && !standaloneVoice && context.authority !== 'present_user'
        && actionId !== 'computer.permissions.openSettings')) return failure('computer_session_required');
      if (standaloneVoice && !privateSelectionRead && !isComputerVoiceShareActionId(actionId)) return failure('present_user_required');
      const clipboard = actionId === 'computer.clipboard.read' || actionId === 'computer.clipboard.write';
      const list = actionId === 'computer.targets.list';
      const computerApprovalPolicy = (COMPUTER_RUNTIME_ACTION_SPEC_FAMILY.approvalPolicies as Partial<Record<string, Readonly<{ shareConsent?: boolean }>>>)[actionId];
      const requiresConsent = computerApprovalPolicy?.shareConsent === true || clipboard;
      const parsed = COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[actionId as keyof typeof COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS].safeParse(rawInput);
      if (!parsed.success) return failure('invalid_parameters');
      if (parsed.data.machineId !== input.machineId) return failure('computer_machine_mismatch');
      context.signal?.throwIfAborted();
      let scope: ComputerRequesterScope;
      try { scope = await resolveComputerRequesterScope({ machineId: input.machineId, host: input.requesterHost, context }); }
      catch (error) { return computerNativeFailure(error, actionId); }
      const desktopKey = scope.kind === 'personal' ? scope.key : undefined;
      const resolveConnection = async (requestedDisplayId?: string) => {
        if (scope.kind === 'owner') return resolveOwnerConnection(requestedDisplayId);
        const connection = (await personalDesktop(scope)).connection;
        if (requestedDisplayId && requestedDisplayId.replace(/\.0$/, '') !== connection.displayId.replace(/\.0$/, '')) {
          throw new ComputerDriverError('access_denied');
        }
        return connection;
      };
      if (actionId === 'computer.permissions.openSettings') {
        if (scope.kind === 'personal') return failure('access_denied');
        return await openComputerPrivacySettings(ComputerOpenSettingsRequestV1Schema.parse(parsed.data).permission, context.signal);
      }
      const sourceIdentity: ComputerSourceIdentityV1 | undefined = sessionId ? { kind: 'session', sessionId }
        : context.machineAdmission ? { kind: 'machine-person', personId: scope.kind === 'personal'
          ? scope.identity.requester.accountId : context.machineAdmission.actorAccountId } : undefined;
      if (!sourceIdentity) return failure('computer_session_required');
      if (isComputerRecordingActionIdV1(actionId) && actionId !== COMPUTER_RECORDING_ACTION_IDS_V1.start) {
        // Retained records remain stoppable/readable after provider removal or target closure.
        const request = parsed.data as ComputerRecordingActionInput;
        return recording.dispatch(actionId, request, sourceIdentity, desktopKey, context, scope.requesterAccountId);
      }
      const selected = (provider: ComputerProviderIdV1) => findSelected(sourceIdentity, provider, desktopKey);
      const selection = (provider: ComputerProviderIdV1) => selectionFor(sourceIdentity, provider, desktopKey);
      const settings = input.resolveProviderSettings?.();
      const requestedProvider = parsed.data.provider;
      const recovery = isComputerRecoveryActionIdV1(actionId);
      const requestedSourceId = 'sourceId' in parsed.data ? parsed.data.sourceId : undefined;
      if (standaloneVoice && !privateSelectionRead && !requestedSourceId) {
        return failure('computer_target_selection_required');
      }
      // An open share keeps the driver that opened it; a newly chosen default applies from the next share.
      const findOpenSource = () => {
        if (requestedProvider) return selected(requestedProvider);
        const openSources = input.registry.list().flatMap(entry => entry.computer
          && computerSourceIdentityKeyV1(entry.computer.sourceIdentity) === computerSourceIdentityKeyV1(sourceIdentity)
          && entry.computer.desktopKey === desktopKey ? [entry.computer] : []);
        return openSources.find(source => source.sourceId === requestedSourceId)
          ?? openSources.find(source => source.provider === resolveComputerProviderId({ settings })) ?? openSources[0];
      };
      const choosesNext = list || actionId === 'computer.target.select';
      const namedProvider = requestedProvider ?? (choosesNext ? undefined : findOpenSource()?.provider);
      let provider: ComputerProviderIdV1;
      let executablePath: string | undefined;
      try {
        if (recovery) {
          // Selection reads bind the later Action without re-evaluating availability.
          // A retained source also owns stop/status after its provider is removed.
          provider = resolveComputerProviderId({ provider: namedProvider, settings });
        } else {
          ({ provider, executablePath } = await resolveComputerProvider({ provider: namedProvider, settings, executablePath: input.executablePath }));
        }
      } catch (error) { return computerNativeFailure(error, actionId); }
      const createDriver = async (connection: Awaited<ReturnType<typeof resolveConnection>>) => {
        if (scope.kind === 'owner') return createManagedComputerDriver({ ...connection, executablePath, provider });
        if (!executablePath) throw new ComputerProviderUnavailableError(provider);
        return (await personalDesktop(scope)).createDriver({ executablePath, provider });
      };
      const failSelectedSource = async (source: ComputerCaptureSource, error: unknown) => {
        const nativeFailure = computerNativeFailure(error, actionId);
        const reason = nativeFailure.errorCode;
        if (!isComputerTargetLossReason(reason)) return nativeFailure;
        try {
          await closeSource(source, reason);
          if (selected(provider) === source) input.registry.unregister(source.sourceId);
        } catch (cleanupError) {
          computerNativeFailure(cleanupError, actionId);
        }
        // Selection and status reads can be unbound. Name the source the daemon actually found unavailable.
        return { ...nativeFailure, details: { sourceId: source.sourceId } };
      };
      if (actionId === 'computer.target.get') {
        const source = selected(provider);
        if (!source) return selection(provider);
        let target: Awaited<ReturnType<ComputerCaptureSource['resolveTarget']>>;
        try { target = await source.resolveTarget(); }
        catch (error) { return await failSelectedSource(source, error); }
        if (!target) {
          try {
            await closeSource(source);
            if (selected(provider) === source) input.registry.unregister(source.sourceId);
          } catch (error) { return computerNativeFailure(error, actionId); }
        }
        return selection(provider);
      }
      if (list) {
        const request = ComputerTargetsListRequestV1Schema.parse(parsed.data);
        let driver: Awaited<ReturnType<typeof createManagedComputerDriver>>;
        try {
          driver = await createDriver(await resolveConnection(request.displayId));
        } catch (error) {
          // An unsupported desktop or a missing driver is the picker's typed explanation, not a thrown RPC.
          return computerNativeFailure(error, actionId);
        }
        try {
          const targets = await driver.listTargets({ includeThumbnails: context.authority === 'present_user' });
          const grants = await driver.checkPermissions();
          return { provider, targets: targets.map(({ target, title, appName, label, width, height, thumbnail }) => ({ target, ...(title ? { title } : {}),
            ...(label ? { label } : {}), ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}),
            ...(appName ? { appName } : {}), ...(context.authority === 'present_user' && thumbnail ? { thumbnail } : {}) })),
            displays: targets.some(entry => entry.target.kind === 'display') ? { status: 'available' }
              : { status: 'unavailable', code: 'display_enumeration_unsupported' },
            grants: { capture: grants.capture, input: grants.input } };
        } catch (error) { return computerNativeFailure(error, actionId); }
        finally { await driver.close(); }
      }
      if (actionId === 'computer.target.select') {
        const request = ComputerTargetSelectRequestV1Schema.parse(parsed.data);
        const access = resolveComputerAccess(request.access);
        // What this choice replaces: the named driver's share, or the open one even when another driver opened it.
        const existing = findOpenSource();
        const select = (source: import('./source').ComputerCaptureSource) => {
          // Choosing the window for this Session's agent, in the picker or on its request, is the person's yes to its first look
          // or click. A choice on the Machine's own page is for watching, until it is shared with Voice.
          if (context.authority === 'present_user' && (request.agentConsent || sourceIdentity.kind === 'session' && context.surface === 'ui')
            || context.approvedActionReplay?.personDecision) source.grantConsent();
          return selection(provider);
        };
        if (request.target && conflictingSelection(sourceIdentity, provider, request.target)) return failure('computer_target_in_use');
        if (request.target && existing?.provider === provider && !existing.status().uncertain && !existing.isClosed()
          && access === existing.access && computerTargetKey(request.target) === computerTargetKey(existing.target)) return select(existing);
        let connection: Awaited<ReturnType<typeof resolveConnection>>;
        let driver: Awaited<ReturnType<typeof createManagedComputerDriver>>;
        try {
          connection = await resolveConnection(request.target?.displayId);
          driver = await createDriver(connection);
        }
        catch (error) { return computerNativeFailure(error, actionId); }
        let target: ComputerTargetV1;
        let title: string | undefined;
        let appName: string | undefined;
        try {
          const targets = await driver.listTargets();
          const requestedIdentity = request.target;
          const hint = request.requestedTarget?.toLowerCase();
          const matches = requestedIdentity
            ? targets.filter(entry => computerTargetKey(entry.target) === computerTargetKey(requestedIdentity))
            : targets.filter(entry => hint && (entry.title?.toLowerCase().includes(hint) || entry.appName?.toLowerCase().includes(hint)));
          const match = matches.length === 1 ? matches[0] : undefined;
          if (!match) return failure(requestedIdentity ? 'computer_target_not_available' : 'computer_target_selection_required');
          target = match.target;
          title = match.title;
          appName = match.appName;
        } catch (error) { return computerNativeFailure(error, actionId); }
        finally { await driver.close(); }
        context.signal?.throwIfAborted();
        if (conflictingSelection(sourceIdentity, provider, target)) return failure('computer_target_in_use');
        if (findOpenSource() !== existing) return failure('computer_target_selection_changed');
        if (existing?.provider === provider && !existing.isClosed() && !existing.status().uncertain
          && access === existing.access && computerTargetKey(target) === computerTargetKey(existing.target)) return select(existing);
        if (existing) {
          try { await closeSource(existing); } catch (error) { return computerNativeFailure(error, actionId); }
          if (findOpenSource() !== existing) return failure('computer_target_selection_changed');
          input.registry.unregister(existing.sourceId);
        }
        // Native enumeration may await: recheck the single owning registry before replacement.
        if (selected(provider)) return failure('computer_target_selection_changed');
        if (conflictingSelection(sourceIdentity, provider, target)) return failure('computer_target_in_use');
        const source = createComputerCaptureSource({ sourceIdentity, target, title, appName, access, executablePath, provider,
          environment: connection.environment, desktopKey, holder: scope.holder, previousInputControl: existing?.inputControl,
          async onCaptureEnded(sourceId, loss) {
            if (!loss) return recording.closeSource(sourceId);
            await closeSource(source, loss);
            if (selected(provider) === source) input.registry.unregister(sourceId);
          },
          ...(scope.kind === 'personal' ? { createDriver: () => createDriver(connection) } : {}) });
        const sourceId = source.sourceId;
        input.registry.register({ sourceId, streamFamily: 'screen', computer: source, adapter: source.adapter,
          capabilities: { v: 1, sourceId, sourceKind: 'screen', supportedCodecs: ['image.frame.v1'], inputMode: 'shared', sidebands: [], health: { status: 'available' } } });
        return select(source);
      }
      const request = ComputerTargetRequestV1Schema.parse({ machineId: parsed.data.machineId,
        target: 'target' in parsed.data ? parsed.data.target : undefined,
        sourceId: 'sourceId' in parsed.data ? parsed.data.sourceId : undefined });
      const source = selected(provider);
      const element = actionId === 'computer.input' && ComputerInputRequestV1Schema.parse(parsed.data).operation.kind === 'element';
      if (element && request.sourceId && request.sourceId !== source?.sourceId) return failure('computer_element_stale');
      if (!source) return (!standaloneVoice && requiresConsent && !clipboard && actionId !== COMPUTER_RECORDING_ACTION_IDS_V1.start)
        ? { status: 'target_selection_required', approvalDisplay: selection(provider).approvalDisplay }
        : failure('computer_target_not_open');
      const sourceId = source.sourceId;
      if ((request.sourceId && request.sourceId !== sourceId)
        || (request.target && computerTargetKey(request.target) !== computerTargetKey(source.target))) return failure('computer_target_selection_changed');
      if (source.access === 'see') {
        if (actionId === 'computer.input') {
          if (context.surface === 'agent' || context.surface === 'mcp') {
            return failure('computer_access_read_only', 'The person shared this window for viewing only. Ask them to allow control.');
          }
          return { target: source.target, sourceId, provider, status: 'failed', code: 'computer_access_read_only' };
        }
        if (actionId === 'computer.clipboard.write' && context.authority !== 'present_user') {
          return { ok: false, code: 'computer_access_read_only' };
        }
      }
      if (requiresConsent
        && context.authority !== 'present_user' && !source.consentGranted()) {
        if (!context.bypassApprovals) return failure('computer_consent_required',
          'The person has not allowed Agents to use this window yet. Ask them to choose it for this Session, or to approve the first look.');
        source.grantConsent();
      }
      const identity = { target: source.target, sourceId, provider };
      try {
        if (actionId === COMPUTER_RECORDING_ACTION_IDS_V1.start) {
          return recording.start(parsed.data as ComputerRecordingActionInput, source, context, scope.requesterAccountId);
        }
        if (clipboard) return await source.clipboard(actionId === 'computer.clipboard.read' ? { kind: 'read' }
          : { kind: 'write', text: ComputerClipboardWriteRequestV1Schema.parse(parsed.data).text },
          context.authority === 'present_user' ? 'human' : 'agent', context.signal);
        if (actionId === 'computer.capture' || actionId === 'computer.query') {
          const observed = await source.observe(context.authority === 'present_user' ? 'human' : 'agent', context.signal);
          context.signal?.throwIfAborted();
          const media = source.sourceIdentity.kind === 'session'
            ? await writer.write({ sessionId: source.sourceIdentity.sessionId, captureId: observed.captureId, png: observed.png }) : null;
          if (media?.ok) source.setCaptureMedia(observed.captureId, media.media);
          if (actionId === 'computer.query') return { ...identity, status: 'queried', captureId: observed.captureId, accessibility: {
            status: observed.accessibility.complete ? 'complete' : observed.accessibility.nodes.length ? 'partial' : 'unavailable',
            ...(observed.accessibility.degradedReason ? { reason: observed.accessibility.degradedReason } : {}), nodes: observed.accessibility.nodes,
          } };
          if (source.sourceIdentity.kind === 'machine-person') return { ...identity, status: 'captured',
            captureId: observed.captureId, geometry: observed.geometry,
            frame: { mimeType: 'image/png', base64: observed.png.toString('base64') } };
          const targetLabel = source.title.trim() || source.appName?.trim();
          return media?.ok ? { ...identity, status: 'captured', captureId: observed.captureId, geometry: observed.geometry,
            ...(targetLabel ? { targetLabel } : {}), media: media.media }
            : { ...identity, status: 'failed', code: media?.disabledReason ?? 'capture_failed' };
        }
        if (actionId === 'computer.input') {
          const action = ComputerInputRequestV1Schema.parse(parsed.data);
          return await source.input(action.captureId, action.operation, context.authority === 'present_user' ? 'human' : 'agent', context.signal, action.coordinateSpace);
        }
        if (actionId === 'computer.control.status') return await source.readStatus();
        if (actionId === 'computer.control.interrupt') {
          const result = await source.interrupt();
          return { ...identity, status: 'interrupted', completion: result.completion };
        }
        if (actionId === 'computer.control.handBack') return source.handBack()
          ? { ...identity, status: 'dispatched' } : { ...identity, status: 'failed', code: 'control_not_drained' };
        if (actionId === 'computer.target.close') {
          // Close drains input and proves native process retirement. Historical
          // input uncertainty does not make this completed share stop uncertain.
          await closeSource(source);
          if (selected(provider) !== source) return failure('computer_target_selection_changed');
          input.registry.unregister(sourceId);
          return { ...identity, status: 'dispatched' };
        }
        return failure('unsupported_action');
      } catch (error) {
        return await failSelectedSource(source, error);
      }
    },
    closeSession,
    async releaseRequesterSelections({ requesterAccountId, remainingRole }) {
      // A held selection is open-ended access to this Machine's display, so it
      // closes on loss like a terminal. Use keeps only what Use itself admits.
      await closeSources(source => source.holder?.accountId === requesterAccountId
        && (remainingRole !== 'use' || source.holder.role === 'manage'));
      return { kind: 'settled' };
    },
    readRequesterAccountIds: () => [...new Set(input.registry.list()
      .flatMap(entry => entry.computer?.holder ? [entry.computer.holder.accountId] : []))],
    async dispose() {
      // Shut input on every source before shutdown discards recordings.
      const recordings = Promise.resolve().then(() => Promise.allSettled([recording.service.dispose()]));
      try { await closeSources(() => true, async () => { await recordings; }); }
      finally {
        lifetime.abort();
        const cleanup = await Promise.allSettled([
          ...[...personalDesktops.values()].map(async pending => (await pending).dispose())]);
        await desktop.dispose();
        const failed = [...await recordings, ...cleanup].find(result => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
      }
    },
  };
}
