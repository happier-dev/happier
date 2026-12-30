/**
 * The coding Agents this site presents, in one list: the Agents menu, the /agents wall and directory, and the home
 * headline's "<verb> <Agent>." phrases all read this module, so no surface can drop or rename one.
 *
 * The product owns the facts. Each id is a bundled Agent contribution id from
 * apps/cli/assets/bundled-plugin-manifests/*.json (contributes.agents[].id, primary "sessions"); `name` is the
 * manifest title or CLI display name; `experimental` is set exactly where the manifest's description says
 * "(experimental)". agentRoster.test.ts checks the roster against the bundled manifests. Antigravity represents Google.
 * The website cannot import the manifests at build time (it is also built from the release tree, where that path
 * does not exist), which is why this is a transcription guarded by a test rather than an import.
 *
 * `page` names an /agents/<slug> detail page (records in src/data/agents.ts). An Agent without one links to its
 * card on /agents (#agent-<id>), and carries that card's facts here. No thin detail pages: agents.test.ts keeps a
 * doorway-similarity ceiling on the detail set.
 */

export type DirectoryCard = {
  vendor: string;
  command: string;
  standfirst: string;
  /** /agents filter keys: tui, pool, mcp. */
  tags: ReadonlyArray<string>;
  chips: ReadonlyArray<string>;
};

export type RosterAgent = {
  /** Bundled Agent contribution id. */
  id: string;
  /** How people write it; checked against the manifest. */
  name: string;
  /** engines/marks-r11.js key. */
  mark: string;
  /** One short line for the menu. */
  hint: string;
  experimental?: true;
  /** /agents/<page> exists for this Agent. */
  page?: string;
  /** Card facts for an Agent without a detail page. */
  card?: DirectoryCard;
  /** The name in the home headline ("<verb> <headline>."); omitted when the Agent is not a headline phrase. */
  headline?: string;
};

/** Ordered by how many people arrive looking for them. Custom ACP is last: it is the door for every other ACP CLI. */
export const AGENT_ROSTER: ReadonlyArray<RosterAgent> = [
  {
    id: 'claude',
    name: 'Claude Code',
    mark: 'claude',
    hint: 'Unified TUI & subagents',
    page: 'claude-code',
    headline: 'Claude Code',
  },
  {
    id: 'codex',
    name: 'Codex',
    mark: 'codex',
    hint: 'OpenAI CLI & account pools',
    page: 'codex',
    headline: 'Codex',
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    mark: 'antigravity',
    hint: 'Google’s Antigravity CLI',
    headline: 'Antigravity',
    card: {
      vendor: 'Google',
      command: 'happier antigravity',
      standfirst:
        'Google’s Antigravity CLI (agy) running on your own machine with Gemini credentials, native MCP tools, and multi-device session sync.',
      tags: ['pool', 'mcp'],
      chips: ['Account pool', 'Native MCP'],
    },
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    mark: 'opencode',
    hint: 'Open-source multi-model CLI',
    page: 'opencode',
    headline: 'OpenCode',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    mark: 'cursor',
    hint: 'Cursor Agent headless runner',
    page: 'cursor',
    headline: 'Cursor',
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    mark: 'copilot',
    hint: 'Copilot CLI in your workspace',
    page: 'github-copilot',
    headline: 'Copilot',
  },
  {
    id: 'grok',
    name: 'Grok',
    mark: 'grok',
    hint: 'xAI Grok Build CLI',
    experimental: true,
    page: 'grok',
    headline: 'Grok',
  },
  {
    id: 'devin',
    name: 'Devin',
    mark: 'devin',
    hint: 'Cognition’s Devin CLI',
    experimental: true,
    headline: 'Devin',
    card: {
      vendor: 'Cognition',
      command: 'happier devin',
      standfirst:
        'Cognition’s Devin CLI running on your own machine with encrypted transcript sync, permission approvals, and remote steering.',
      tags: ['mcp'],
      chips: ['Native MCP'],
    },
  },
  {
    id: 'droid',
    name: 'Factory Droid',
    mark: 'droid',
    hint: 'Factory’s agent over ACP',
    experimental: true,
    headline: 'Factory Droid',
    card: {
      vendor: 'Factory',
      command: 'happier droid',
      standfirst:
        'Use Factory Droid over ACP on your own machine and follow the session from any device. Send work to a saved Factory environment or browse sessions from your connected Factory account.',
      tags: ['mcp'],
      chips: ['Native MCP', 'ACP'],
    },
  },
  {
    id: 'kiro',
    name: 'Kiro',
    mark: 'kiro',
    hint: 'Spec-driven AWS agent',
    page: 'kiro',
    headline: 'Kiro',
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    mark: 'qwen',
    hint: 'Alibaba Qwen coding CLI',
    page: 'qwen',
    headline: 'Qwen',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    mark: 'kimi',
    hint: 'Moonshot Kimi coding CLI',
    experimental: true,
    page: 'kimi',
    headline: 'Kimi',
  },
  {
    id: 'kilo',
    name: 'Kilo',
    mark: 'kilo',
    hint: 'Kilo Code CLI runner',
    page: 'kilo',
    headline: 'Kilo',
  },
  {
    id: 'auggie',
    name: 'Auggie',
    mark: 'auggie',
    hint: 'Augment Code CLI',
    page: 'auggie',
    headline: 'Auggie',
  },
  {
    id: 'pi',
    name: 'Pi',
    mark: 'pi',
    hint: 'Lightweight coding CLI',
    page: 'pi',
    headline: 'Pi',
  },
  {
    id: 'ohmypi',
    name: 'Oh My Pi',
    mark: 'ohMyPi',
    hint: 'The standalone omp CLI',
    headline: 'Oh My Pi',
    card: {
      vendor: 'can1357',
      command: 'happier ohmypi',
      standfirst:
        'The standalone omp coding CLI with its own release line. Run it on your machine with connected accounts and live session sync.',
      tags: ['pool'],
      chips: ['Account pool', 'CLI tool bridge'],
    },
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy Code',
    mark: 'codebuddy',
    hint: 'Tencent’s CodeBuddy CLI',
    experimental: true,
    headline: 'CodeBuddy',
    card: {
      vendor: 'Tencent',
      command: 'happier codebuddy',
      standfirst:
        'Tencent’s CodeBuddy CLI running locally in your repository with end-to-end encrypted transcripts and unified permissions.',
      tags: ['mcp'],
      chips: ['Native MCP'],
    },
  },
  {
    id: 'muse',
    name: 'Muse',
    mark: 'muse',
    hint: 'Muse with account pools',
    headline: 'Muse',
    card: {
      vendor: 'Muse',
      command: 'happier muse',
      standfirst:
        'Muse coding agent with account pools. Share Muse accounts across sessions and teams without handing out keys.',
      tags: ['pool', 'mcp'],
      chips: ['Account pool', 'Native MCP'],
    },
  },
  {
    id: 'fx',
    name: 'FX',
    mark: 'fx',
    hint: 'FX CLI over ACP',
    experimental: true,
    headline: 'FX',
    card: {
      vendor: 'FX',
      command: 'happier fx',
      standfirst:
        'FX CLI running on your own machine, so source code stays local while you read diffs and approve tool calls from anywhere.',
      tags: ['mcp'],
      chips: ['Native MCP', 'ACP'],
    },
  },
  {
    id: 'custom-acp',
    name: 'Custom ACP',
    mark: 'custom-acp',
    hint: 'Any CLI that speaks ACP',
    card: {
      vendor: 'Any ACP CLI',
      command: 'happier custom-acp',
      standfirst:
        'Wire in any CLI that speaks the Agent Client Protocol (ACP) as a first-class backend without waiting for a release. goose comes from the ACP Registry this way, and sessions you started with it in an older Happier go on.',
      tags: ['mcp'],
      chips: ['Native MCP', 'Custom ACP'],
    },
  },
];

/** Review-only execution engines (manifest primary "executionRuns"): listed on /agents, never in the Agents menu. */
export const REVIEW_ENGINES: ReadonlyArray<
  RosterAgent & { card: DirectoryCard }
> = [
  {
    id: 'coderabbit',
    name: 'CodeRabbit',
    mark: 'coderabbit',
    hint: 'Automated code review',
    card: {
      vendor: 'CodeRabbit',
      command: 'happier session review start',
      standfirst:
        'Automated code review: run CodeRabbit reviews directly inside your Happier workspace.',
      tags: [],
      chips: ['Review engine'],
    },
  },
  {
    id: 'deepsec',
    name: 'DeepSec',
    mark: 'deepsec',
    hint: 'Security review',
    card: {
      vendor: 'DeepSec',
      command: 'happier session review start',
      standfirst:
        'Security review: run DeepSec checks on your repository alongside your coding sessions.',
      tags: [],
      chips: ['Review engine'],
    },
  },
  {
    id: 'roborev',
    name: 'roborev',
    mark: 'roborev',
    hint: 'Review panels',
    card: {
      vendor: 'roborev',
      command: 'happier session review start',
      standfirst:
        'Multi-agent review panels: run roborev reviews across diffs and pull requests.',
      tags: [],
      chips: ['Review engine'],
    },
  },
  {
    id: 'clawpatch',
    name: 'clawpatch',
    mark: 'clawpatch',
    hint: 'Whole-repository review',
    card: {
      vendor: 'clawpatch',
      command: 'happier session review start',
      standfirst:
        'Whole-repository review: scan an entire codebase for issues and candidate patches inside Happier.',
      tags: [],
      chips: ['Review engine'],
    },
  },
];

/** Where an Agent's name links: its detail page, else its card on /agents. */
export function agentHref(agent: Pick<RosterAgent, 'id' | 'page'>): string {
  return agent.page ? `/agents/${agent.page}` : `/agents#agent-${agent.id}`;
}

/** The coding Agents a person picks between; Custom ACP is the open slot for the rest. */
export const NAMED_AGENTS = AGENT_ROSTER.filter(
  (agent) => agent.id !== 'custom-acp',
);

/** Resolve roster counts in localized copy. The offset is the number of agents already named in the sentence. */
export function formatAgentCounts(copy: string): string {
  return copy.replace(/\{agentCount(?:-([1-9]\d*))?\}/g, (_, alreadyNamed: string | undefined) =>
    String(NAMED_AGENTS.length - Number(alreadyNamed ?? 0)),
  );
}

export const CUSTOM_ACP_AGENT = AGENT_ROSTER.find(
  (agent) => agent.id === 'custom-acp',
)!;
