import {
  withAntigravityEngine, withAuggieEngine, withCodeBuddyEngine, withCopilotEngine, withCursorEngine,
  withCustomAcpEngine, withDevinEngine, withDroidEngine, withFxEngine, withGeminiEngine, withGrokEngine,
  withKiloEngine, withKimiEngine, withKiroEngine, withOhMyPiEngine, withQwenEngine,
} from './acp';
import { withClaudeEngine } from './claude';
import { withConnectedCodexEngine } from './codex';
import { describeEngineEffort } from './engineContract';
import { withMuseEngine } from './muse';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';

for (const [agent, withEngine] of [
  ['Antigravity', withAntigravityEngine],
  ['Auggie', withAuggieEngine],
  ['Claude', withClaudeEngine],
  ['CodeBuddy', withCodeBuddyEngine],
  ['Codex Connected Account', withConnectedCodexEngine],
  ['Copilot', withCopilotEngine],
  ['Cursor', withCursorEngine],
  ['Custom ACP', withCustomAcpEngine],
  ['Devin', withDevinEngine],
  ['Droid', withDroidEngine],
  ['FX', withFxEngine],
  ['Gemini', withGeminiEngine],
  ['Grok', withGrokEngine],
  ['Kilo', withKiloEngine],
  ['Kimi', withKimiEngine],
  ['Kiro', withKiroEngine],
  ['Muse', withMuseEngine],
  ['Oh My Pi', withOhMyPiEngine],
  ['OpenCode', withOpenCodeEngine],
  ['Pi', withPiEngine],
  ['Qwen', withQwenEngine],
] as const) {
  describeEngineEffort(agent, withEngine);
}
