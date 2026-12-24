import {
  ANTIGRAVITY_AGENT_ID,
  ANTIGRAVITY_BACKEND_ID,
  ANTIGRAVITY_BINARY_NAME,
} from './install/cliRuntime.js';
import { antigravityConnectedAccountLaunch } from './connectedServices/continuity.js';

export const AGENT_STATE_SHARING_DESCRIPTOR = antigravityConnectedAccountLaunch.stateSharingDescriptor;

// Models are negotiated by native `agy acp` when the Session opens; there is
// no static fallback catalog.
export const AGENT_DEFINITION = Object.freeze({
  id: ANTIGRAVITY_AGENT_ID,
  acpRegistryIds: ['antigravity-acp'] as const,
  core: {
    id: ANTIGRAVITY_AGENT_ID,
    backendDefinition: false,
    cliSubcommand: ANTIGRAVITY_AGENT_ID,
    detectKey: ANTIGRAVITY_BINARY_NAME,
    flavorAliases: [ANTIGRAVITY_BINARY_NAME],
    cloudConnect: null,
    connectedServices: null,
    resume: { vendorResume: 'supported' as const, vendorResumeIdField: 'antigravitySessionId' },
    sessionStorage: { direct: false, persisted: true },
    sessionCapabilities: {
      sessionListing: 'unsupported',
      // agy 1.5.23 advertises ACP sessionCapabilities.fork. Declaring it lets a child Session open as a
      // native fork in its own materialized runtime; each opened runtime publishes the live handshake
      // verdict, and older agy releases are refused before any session/fork request.
      sessionFork: { conversation: 'supported', fromMessage: 'unsupported' },
      sessionRollback: { conversation: 'unsupported' },
      usageLimitRecovery: { checkNow: 'supported' },
    },
    handoff: { vendorStateTransfer: 'unsupported' },
    localControl: {
      supported: true,
      topology: 'exclusive',
      attachStrategy: 'terminal_host',
    },
    // agy acp steers a running turn when another session/prompt arrives (CLI 1.5.0 notes; verified on 1.5.18).
    // agy 1.5.25 answers the first prompt with end_turn milliseconds after a steer arrives, but keeps
    // streaming that reply, then sends its usage_update; the steer's reply follows.
    runtimeInput: { inFlightSteerSupported: true, terminalPromptInjectionSupported: false, inFlightSteerReplyBoundary: 'usage_report' },
    // agy runs a known slash command found anywhere in a prompt, not only a leading one. Built-in
    // commands named in the agy 1.x changelog (agy has no machine-readable command listing offline).
    promptSlashCommandsRunAnywhere: [
      'add-dir', 'agents', 'artifact', 'browser', 'btw', 'changelog', 'clear', 'codesearch', 'compact',
      'config', 'context', 'copy', 'credits', 'diff', 'effort', 'fast', 'fork', 'goal',
      'help', 'hooks', 'keybindings', 'learn', 'login', 'logout', 'mcp', 'model', 'new',
      'open', 'permissions', 'plan', 'planning', 'plugin', 'plugins', 'projects', 'quota', 'record',
      'remote-control', 'rename', 'resume', 'rewind', 'search', 'settings', 'skills', 'swarm', 'tasks',
      'teamwork', 'teamwork-preview', 'theme', 'thinking', 'title', 'usage', 'voice',
    ],
    // agy 1.5.x `/logout` deletes the signed-in token and `/login` starts a new Google sign-in.
    accountSlashCommands: ['/login', '/logout'],
    // Keep Happier-provided MCP tools experimental until an authenticated
    // Antigravity Session exercises them end to end.
    tools: { delivery: 'native_mcp', support: 'experimental' },
  },
  settingsBackendId: ANTIGRAVITY_BACKEND_ID,
  ownedBackendIds: [ANTIGRAVITY_BACKEND_ID],
  // Released accounts persisted the Agents enable/disable toggle under the
  // concrete backend ids Antigravity used to own. The declarative ACP runtime
  // replaced those runtimes, but their persisted state must keep projecting
  // through the one compatibility reader instead of silently re-enabling a
  // disabled Agent. These ids name settings keys only; no runtime is restored.
  enablementCompatibilityBackendIds: ['antigravity-localharness', 'antigravity-terminal'],
  // Its default/accept-edits/auto modes are approval levels owned by permissions; Plan is the one agent mode.
  sessionModeDescriptor: { source: 'acp', semantics: 'agent-modes', runtimeSwitch: 'acp-setSessionMode', agentModeIds: ['plan'], planModeId: 'plan' },
  sessionModesKind: 'acpAgentModes',
} as const);
