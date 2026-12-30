import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import type { ResolvedActionDefinition } from '../../apps/cli/src/plugins/projection/registry/types.ts';
import { AGENT_ACTION_EXCLUSION_REASONS, listActionSpecs, listActionCliCommandDeclarations,
  listVoiceToolActionSpecs } from '../../packages/protocol/src/actions/actionSpecs.ts';
import { listActionSpecsForCatalogSurface } from '../../packages/protocol/src/actions/actionCatalog.ts';
import { SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1, SIDE_QUESTION_START_ACTION_ID, type ActionId } from '../../packages/protocol/src/actions/actionIds.ts';
import { DISCUSSION_REACTION_MUTATE_ACTION_ID_V1 } from '../../packages/protocol/src/discussions/idsV1.ts';
import { HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_ID_SET_V1 } from '../../packages/protocol/src/home/governance/actionIdsV1.ts';
import { BUILT_IN_SETTINGS_DECLARATIONS_V1, buildBuiltInAccountSettingMutationV1,
  readPortablePlatformAccountSettingBindingV1, resolveBuiltInAccountSettingResetValueV1 } from '../../packages/protocol/src/actions/settings/settingsDeclarations.ts';
import { accountSettingsParse } from '../../packages/protocol/src/account/settings/accountSettings.ts';
import { collectActionDispatchParity, readActionDispatchGraph } from './lib/actionDispatchParity.ts';
import { collectUiActionParity, readUiActionParitySources } from './lib/uiActionParity.ts';

const UI_AUDIT_AGENT_EXCLUSION_REASONS = {
  [DISCUSSION_REACTION_MUTATE_ACTION_ID_V1]: 'Plan E limits this reaction to the present person holding the mounted Discussion key (1c37efffd54).',
  [SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1]: 'Plan E makes this reaction person-owned. The Agent receives the resulting wake (FINAL-1211, cross-surface QA).',
  'plugins.change.decline': 'Only the App that showed the person the plugin change review can decline it (99e754be3515).',
  [SIDE_QUESTION_START_ACTION_ID]: 'Owner ruling on side questions in shared Sessions reserves this private flow for the person, using their own AI account (OWNER-RULINGS.md, Side questions in a shared Session).',
  'session.export': 'The Plans and Support plan of 2026-11-03 lists UI and CLI only. The connected app saves the file on the person’s device (PROGRAM.md, Canonical Actions).',
  'operator.community_index.reports.list': 'Only the operators of the Community index moderate it, with their own operator access (PLAN-B-STORE-COMMUNITY-INDEX.md, Operator Moderation).',
  'operator.community_index.listing.restrict': 'Only the operators of the Community index moderate it, with their own operator access (PLAN-B-STORE-COMMUNITY-INDEX.md, Operator Moderation).',
  'operator.community_index.listing.restore': 'Only the operators of the Community index moderate it, with their own operator access (PLAN-B-STORE-COMMUNITY-INDEX.md, Operator Moderation).',
  'operator.community_index.report.dismiss': 'Only the operators of the Community index moderate it, with their own operator access (PLAN-B-STORE-COMMUNITY-INDEX.md, Operator Moderation).',
  'homes.clientCertificate.replace': 'Only the App that holds this device’s certificate for the Home can change it (82516a7d447).',
  'homes.clientCertificate.remove': 'Only the App that holds this device’s certificate for the Home can change it (82516a7d447).',
} satisfies Partial<Record<ActionId, string>>;

function runCliDispatchProbe(source: string, args: readonly string[] = []): string {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const home = mkdtempSync(resolve(tmpdir(), 'action-dispatch-host-'));
  const environment: NodeJS.ProcessEnv = { ...process.env,
    HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'http://127.0.0.1:1' };
  delete environment.HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE;
  try {
    return execFileSync(process.execPath, ['--conditions=happier-source', '--import',
      './scripts/testing/process/registerCliSourceRuntime.mjs', '--input-type=module', '-', ...args],
    { cwd: root, encoding: 'utf8', env: environment, input: source });
  } finally { rmSync(home, { recursive: true, force: true }); }
}

function readProbeEvidence(output: string, marker: string): string {
  const line = output.split('\n').find(line => line.startsWith(marker));
  if (!line) throw new Error(`CLI probe did not produce ${marker.trim()} evidence`);
  return line.slice(marker.length);
}

export function readCurrentSetupActionRegistrations(ids: ReadonlySet<string>): {
  missing: string[];
  railwayCreate: ResolvedActionDefinition['surfaces'] | null;
} {
  const output = runCliDispatchProbe(`
      import { listActionCliCommandDeclarations, listActionSpecs, listVoiceToolActionSpecs } from './packages/protocol/src/actions/actionSpecs.ts';
      import { loadSignedRootActionSpecAsync } from './packages/protocol/src/actions/actionSpecsAsync.ts';
      import { listActionSpecsForCatalogSurface } from './packages/protocol/src/actions/actionCatalog.ts';
      import { isActionDirectToolExposedOn } from './packages/protocol/src/actions/actionToolExposure.ts';
      import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from './packages/protocol/src/rpc/methods.ts';
      import { compileActionCliFields, listCompiledActionCliCommands } from './apps/cli/src/cli/actions/compiledCommands.ts';
      import { createActionToolCatalog, isActionAvailableOnToolSurface } from './apps/cli/src/agent/tools/happierTools/actionToolCatalog.ts';
      import { createHappierToolInventory } from './apps/cli/src/agent/tools/happierTools/listBuiltInHappierTools.ts';
      import { registerHappierMcpBuiltInTools } from './apps/cli/src/mcp/server/registerHappierMcpBuiltInTools.ts';
      import { withSetupRpcRegistrations, SETUP_RPC_REGISTRATION_ACTION_IDS } from './apps/cli/src/testkit/setupRpcRegistrations.ts';
      import { formatQualifiedPluginActionId } from './packages/protocol/src/plugins/actions/qualifiedActionId.ts';
      import { resolveBuiltInContributions } from './apps/cli/src/plugins/projection/registry/resolveBuiltInContributions.ts';

      const ids = new Set(JSON.parse(process.argv[2]));
      const missing = [];
      const catalog = createActionToolCatalog();
      const agent = createHappierToolInventory({ surface: 'agent', actionsSettings: null });
      const voice = createHappierToolInventory({ surface: 'voice', actionsSettings: null });
      const mcpTools = new Set();
      const unused = async () => { throw new Error('registration census attempted an effect'); };
      const mcp = registerHappierMcpBuiltInTools({ registerTool: name => { mcpTools.add(name); } }, {
        surface: 'mcp', actionsSettings: null, deps: { changeTitle: unused, executeActionByToolName: unused },
      });
      for (const [surface, inventory, names] of [
        ['agent', agent, new Set(agent.tools.map(tool => tool.name))], ['mcp', mcp, mcpTools],
      ]) {
        if (!names.has('action_execute')) missing.push(surface + ': action_execute');
        for (const spec of listActionSpecsForCatalogSurface({ surface })) {
          if (!ids.has(spec.id)) continue;
          if (!isActionAvailableOnToolSurface({ actionId: spec.id, surface, actionsSettings: null }, catalog)) {
            missing.push(surface + ': ' + spec.id);
          }
          const directName = spec.bindings?.mcpToolName;
          if (directName && isActionDirectToolExposedOn(spec, surface)
            && (!names.has(directName) || inventory.actionToolNameToId.get(directName) !== spec.id)) {
            missing.push(surface + ' direct: ' + spec.id);
          }
        }
      }

      const commands = listCompiledActionCliCommands();
      for (const { spec, binding } of listActionCliCommandDeclarations()) {
        if (ids.has(spec.id) && !commands.some(command => command.actionId === spec.id
          && command.path.length === binding.path.length && command.path.every((part, i) => part === binding.path[i]))) {
          missing.push('cli command: ' + binding.path.join(' '));
        }
      }
      for (const { id } of listActionSpecsForCatalogSurface({ surface: 'cli' })) {
        if (!ids.has(id)) continue;
        const spec = await loadSignedRootActionSpecAsync(id);
        if (spec) compileActionCliFields(spec);
        else missing.push('cli invoke: ' + id);
      }

      const voiceActionIds = new Set(voice.actionToolNameToId.values());
      for (const spec of listVoiceToolActionSpecs()) {
        if (ids.has(spec.id) && !voiceActionIds.has(spec.id)) missing.push('voice: ' + spec.id);
      }

      const coveredRpcIds = new Set(SETUP_RPC_REGISTRATION_ACTION_IDS);
      await withSetupRpcRegistrations(manager => {
        if (!manager.hasHandler(EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1)) missing.push('rpc: ' + EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1);
        for (const spec of listActionSpecs()) {
          if (!ids.has(spec.id) || !spec.surfaces.rpc) continue;
          const methods = [spec.bindings?.rpcMethod, ...(spec.bindings?.rpcMethodAliases ?? [])].filter(Boolean);
          if (methods.length === 0) missing.push('rpc binding: ' + spec.id);
          if (!coveredRpcIds.has(spec.id)) continue;
          for (const method of methods) if (!manager.hasHandler(method)) missing.push('rpc: ' + spec.id + ' ' + method);
        }
      });

      const railwayCreate = (resolveBuiltInContributions().actions ?? []).find(action => action.identity
        && formatQualifiedPluginActionId(action.identity) === 'happier.deploy.railway/actions/project-create');
      console.log('SETUP_ACTION_REGISTRATIONS ' + JSON.stringify({ missing, railwayCreate: railwayCreate?.definition.surfaces ?? null }));
  `, [JSON.stringify([...ids])]);
  return JSON.parse(readProbeEvidence(output, 'SETUP_ACTION_REGISTRATIONS '));
}

/** Source graph with sampled runtime evidence for the advisory dispatch report. */
export function readCurrentActionDispatchParity(specs = listActionSpecs()) {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const output = runCliDispatchProbe(`
      import { withSetupRpcRegistrations, SETUP_RPC_REGISTRATION_ACTION_IDS } from './apps/cli/src/testkit/setupRpcRegistrations.ts';
      import { listActionSpecs, hasDeclaredActionDaemonIngress } from './packages/protocol/src/actions/actionSpecs.ts';
      import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1 } from './packages/protocol/src/rpc/methods.ts';
      import { registerHooks } from 'node:module';
      import { createCliActionHost } from './apps/cli/src/session/actions/createCliActionExecutor.ts';
      import { createAccountServerActionDeps } from './apps/cli/src/api/accountServerActionDeps.ts';
      import { createActionSettingsProvider } from './apps/cli/src/settings/actionsSettingsProvider.ts';
      import { seedCliTokenOnlyAuthForServer } from './packages/tests/src/testkit/cliAuth.ts';
      import { readStoredCredentialsForServerId } from './apps/cli/src/persistence.ts';
      import { AuthTokenProvenanceSchema } from './packages/protocol/src/auth/authToken.ts';
      import { formatQualifiedPluginActionId } from './packages/protocol/src/plugins/actions/qualifiedActionId.ts';
      import { resolveBuiltInContributions } from './apps/cli/src/plugins/projection/registry/resolveBuiltInContributions.ts';
      // This subprocess runs the UI admission owner on Node, like UI Vitest.
      const uuidAdapter = new URL('./apps/ui/sources/platform/randomUUID.node.ts', import.meta.url).href;
      const uiAliases = registerHooks({ resolve(specifier, context, nextResolve) {
        return nextResolve(specifier === '@/platform/randomUUID' ? uuidAdapter : specifier, context);
      } });
      const { isUiMachineOwnedAdmissionAction } = await import('./apps/ui/sources/sync/ops/actions/executeMachineActionAtDaemon.ts');
      uiAliases.deregister();
      const provenance = AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' });
      const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'dispatch-account', tokenEpoch: 0, provenance })).toString('base64url') + '.fixture-signature';
      const origin = 'http://127.0.0.1:1';
      const seeded = await seedCliTokenOnlyAuthForServer({ cliHome: process.env.HAPPIER_HOME_DIR, serverUrl: origin, token });
      const credentials = await readStoredCredentialsForServerId(seeded.serverId);
      if (!credentials || credentials.encryption !== null) throw new Error('plain stored fixture credentials missing');
      const home = { serverId: seeded.serverId, serverHttpBaseUrl: origin };
      // A configured authenticated host. No effect or network request runs;
      // constructors install the actual native ports used by the CLI factory.
      const host = createCliActionHost({ token: credentials.token, credentials, mode: 'plain', ctx: null,
        sessionId: 'cli-global', ...home, externalActionClient: true,
        actionsSettingsProvider: createActionSettingsProvider(),
        accountServerActionDeps: createAccountServerActionDeps({ token: credentials.token, credentials, ...home,
          isCredentialCurrent: () => true }),
      });
      const callable = value => typeof value === 'function' || value !== null && typeof value === 'object'
        && Object.values(value).some(member => typeof member === 'function');
      const hostPorts = Object.entries(host.deps).filter(([, value]) => callable(value)).map(([key]) => key);
      const methods = [...new Set(listActionSpecs().flatMap(spec =>
        [spec.bindings?.rpcMethod, ...(spec.bindings?.rpcMethodAliases ?? [])]).filter(Boolean)), EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1];
      const registered = await withSetupRpcRegistrations(manager => methods.filter(method => manager.hasHandler(method)));
      const bundledPluginActions = (resolveBuiltInContributions().actions ?? []).flatMap(action =>
        action.identity ? [{ id: formatQualifiedPluginActionId(action.identity), surfaces: action.definition.surfaces }] : []);
      console.log('ACTION_DISPATCH_EVIDENCE ' + JSON.stringify({
        registered, coveredActionIds: SETUP_RPC_REGISTRATION_ACTION_IDS, hostPorts, bundledPluginActions,
        // A catalog audit has no admitted operands. For input-dependent Actions,
        // inspect whether their declaration includes a UI-to-Machine route.
        uiMachineActionIds: listActionSpecs().filter(spec => spec.executionPlacementForInput
          ? hasDeclaredActionDaemonIngress(spec, 'ui')
            && (spec.executionPlacements ?? [spec.executionPlacement]).includes('machine')
          : isUiMachineOwnedAdmissionAction(spec.id, undefined)).map(spec => spec.id),
        hostMachineActionIds: listActionSpecs().filter(spec => hasDeclaredActionDaemonIngress(spec, 'cli')).map(spec => spec.id),
      }));
    `);
  const evidence: {
    registered: string[];
    coveredActionIds: string[];
    uiMachineActionIds: string[];
    hostMachineActionIds: string[];
    hostPorts: string[];
    bundledPluginActions: { id: string; surfaces: ResolvedActionDefinition['surfaces'] }[];
  } = JSON.parse(readProbeEvidence(output, 'ACTION_DISPATCH_EVIDENCE '));
  const graph = { ...readActionDispatchGraph(root), hostPorts: evidence.hostPorts };
  const catalog = (surface: 'ui' | 'cli' | 'agent' | 'mcp') => new Set(listActionSpecsForCatalogSurface({ surface }).map(spec => spec.id));
  const findings = collectActionDispatchParity(graph, specs, {
    ui: catalog('ui'), cli: catalog('cli'), agent: catalog('agent'), mcp: catalog('mcp'),
    voice: new Set(listVoiceToolActionSpecs().map(spec => spec.id)),
  }, new Set(evidence.registered), new Set(evidence.coveredActionIds), new Set(evidence.uiMachineActionIds), new Set(evidence.hostMachineActionIds));
  const coverage = Object.fromEntries(['account', 'machine', 'client', 'session'].map(placement => {
    const rows = specs.filter(spec => spec.executionPlacement === placement);
    return [placement, { declared: rows.length, mapped: rows.filter(spec => graph.requirements[spec.id]).length }];
  }));
  return { canonicalSpecs: specs.length, mappedSpecs: specs.filter(spec => graph.requirements[spec.id]).length,
    // Plugin declarations are counted from the manifest projection. Their
    // handlers bind at installation, outside the host's static port graph.
    bundledPluginActions: evidence.bundledPluginActions,
    coverage, unmappedActionIds: specs.filter(spec => !graph.requirements[spec.id]).map(spec => spec.id),
    uiPorts: graph.uiPorts.length, hostPorts: graph.hostPorts.length, mcpPorts: graph.mcpPorts?.length, daemonPorts: graph.daemonPorts?.length,
    uiMachineDispatch: graph.uiMachineDispatch, clientReverseDispatch: graph.clientReverseDispatch, hostMachineDispatch: graph.hostMachineDispatch,
    voiceDispatch: graph.voiceDispatch,
    cliDispatch: graph.cliDispatch, sessionToolDispatch: graph.sessionToolDispatch, standaloneToolDispatch: graph.standaloneToolDispatch,
    hostClientDispatch: graph.hostClientDispatch,
    registeredRpcMethods: evidence.registered.length, findings, requirements: graph.requirements, children: graph.children };
}

// Development diagnostic for the same source walker consumed by the UI parity test.
export function readCurrentUiActionParity() {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const files = readUiActionParitySources(root);
  const specs = listActionSpecs();
  const defaults = accountSettingsParse({});
  const settingBindings = new Map<string, string[]>();
  for (const declaration of BUILT_IN_SETTINGS_DECLARATIONS_V1) {
    if (declaration.storage?.scope !== 'account' || declaration.storage.access !== 'read_write') continue;
    // Ask the real pure semantic owner for an admitted reset delta; no write or service runs.
    const reset = resolveBuiltInAccountSettingResetValueV1(declaration);
    const delta = reset.success ? buildBuiltInAccountSettingMutationV1(declaration, defaults, reset.value) : null;
    for (const key of Object.keys(delta ?? {})) {
      const anchors = settingBindings.get(`account:${key}`) ?? [];
      anchors.push(declaration.anchor);
      settingBindings.set(`account:${key}`, anchors);
    }
    // The semantic Enter-to-send row binds a different canonical key per host.
    // Read both owners; an arbitrary metadata option never authorizes a write.
    for (const platform of ['web', 'native'] as const) {
      const binding = readPortablePlatformAccountSettingBindingV1(declaration, platform);
      if (!binding || binding.access !== 'read_write') continue;
      const anchors = settingBindings.get(`account:${binding.key}`) ?? [];
      anchors.push(declaration.anchor);
      settingBindings.set(`account:${binding.key}`, anchors);
    }
  }
  return { sourceFiles: files.length, canonicalSpecs: specs.length,
    ...collectUiActionParity(files, specs, BUILT_IN_SETTINGS_DECLARATIONS_V1, {
      sourceRoot: root,
      agentIds: new Set(listActionSpecsForCatalogSurface({ surface: 'agent' }).map(spec => spec.id)),
      mcpIds: new Set(listActionSpecsForCatalogSurface({ surface: 'mcp' }).map(spec => spec.id)),
      requiredMcpIds: HOME_GOVERNANCE_EXTERNAL_MCP_READ_ACTION_ID_SET_V1,
      cliIds: new Set(listActionSpecsForCatalogSurface({ surface: 'cli' }).map(spec => spec.id)),
      cliCommandIds: new Set(listActionCliCommandDeclarations().map(({ spec }) => spec.id)),
      agentExclusionReasons: new Map(Object.entries({ ...AGENT_ACTION_EXCLUSION_REASONS, ...UI_AUDIT_AGENT_EXCLUSION_REASONS })),
      settingBindings,
    }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--dispatch')) {
    const report = readCurrentActionDispatchParity();
    console.log(JSON.stringify(report));
    if (report.findings.length) process.exitCode = 1;
  } else {
    const report = readCurrentUiActionParity();
    console.log(`UI Action parity: ${report.sourceFiles} source files, ${report.canonicalSpecs} canonical specs, `
      + `${report.actions.length} Action sites, ${report.settings.length} settings sites, ${report.findings.length} findings`);
    console.log(JSON.stringify(report));
    if (report.findings.length || !report.actions.length || !report.settings.length) process.exitCode = 1;
  }
}
