import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), '..');

export function resolveBuiltInPromptsPaths(root = repoRoot) {
  return Object.freeze({
    diagnoseSkillPath: path.join(root, '.agents', 'skills', 'happier-diagnose', 'SKILL.md'),
    diagnoseRuntimeEvidencePath: path.join(
      root,
      '.agents',
      'skills',
      'happier-diagnose',
      'references',
      'runtime-evidence.md',
    ),
    diagnoseReportingPath: path.join(
      root,
      '.agents',
      'skills',
      'happier-diagnose',
      'references',
      'reporting.md',
    ),
    outputPath: path.join(
      root,
      'apps',
      'ui',
      'sources',
      'sync',
      'domains',
      'input',
      'slashCommands',
      'builtInPrompts.ts',
    ),
  });
}

export function renderBundledDiagnosePrompt({
  diagnoseSkillMarkdown,
  diagnoseRuntimeEvidenceMarkdown,
  diagnoseReportingMarkdown,
}) {
  return `${diagnoseSkillMarkdown.trimEnd()}

---

# Bundled references for the built-in prompt

The repository skill normally loads the following references on demand. They are bundled here because the built-in \`/happier-diagnose\` prompt must remain self-contained.

## Runtime evidence reference

${diagnoseRuntimeEvidenceMarkdown.trim()}

---

## Reporting reference

${diagnoseReportingMarkdown.trim()}
`;
}

export function renderBuiltInPromptsSource({
  diagnoseSkillMarkdown,
  diagnoseRuntimeEvidenceMarkdown,
  diagnoseReportingMarkdown,
}) {
  const serializedDiagnoseSkill = JSON.stringify(
    renderBundledDiagnosePrompt({
      diagnoseSkillMarkdown,
      diagnoseRuntimeEvidenceMarkdown,
      diagnoseReportingMarkdown,
    }),
  );

  return `// AUTO-GENERATED from .agents/skills/happier-diagnose/SKILL.md and its bundled references.
// Regenerate with: node scripts/generateBuiltInPrompts.mjs
// Validate freshness with: node scripts/generateBuiltInPrompts.mjs --check
//
// Built-in core slash commands available in any Happier session, no user
// configuration needed. Each entry's body is sent verbatim to the agent when
// the user types the matching token.

import { HAPPIER_DIAGNOSE_SLASH_COMMAND_TOKEN_V1 } from '@happier-dev/protocol/prompts/library/promptInvocationsV1';

export type BuiltInPrompt = Readonly<{
    token: string;
    title: string;
    /** Markdown body sent to the agent as the user message. */
    body: string;
    /** Whether arguments after the token are appended to the body. */
    allowArgs: boolean;
}>;

export const HAPPIER_DIAGNOSE_BODY: string = ${serializedDiagnoseSkill};

export const BUILT_IN_PROMPTS: ReadonlyArray<BuiltInPrompt> = Object.freeze([
    Object.freeze({
        token: HAPPIER_DIAGNOSE_SLASH_COMMAND_TOKEN_V1,
        title: 'Diagnose Happier Issue',
        body: HAPPIER_DIAGNOSE_BODY,
        allowArgs: true,
    }),
]);

export function findBuiltInPrompt(token: string): BuiltInPrompt | null {
    const normalized = String(token ?? '').trim().toLowerCase();
    if (normalized.length === 0) return null;
    for (const entry of BUILT_IN_PROMPTS) {
        if (entry.token.toLowerCase() === normalized) return entry;
    }
    return null;
}
`;
}

const SESSION_CONTROL_SKILL = '.agents/skills/happier-session-control';
const SESSION_CONTROL_FILES = Object.freeze(['SKILL.md', 'references/working-with-sessions.md', 'references/mcp-tools.md']);

/**
 * The Session guidance has one source, the repository Skill. The OpenClaw plugin is installed by copying its folder,
 * so it needs the files themselves. A connected assistant has only Happier's MCP tools: Home serves it a Skill without the
 * commands.
 */
export async function renderSessionControlSkillFiles(root = repoRoot) {
  const [skill, working, tools] = await Promise.all(SESSION_CONTROL_FILES.map(
    (file) => readFile(path.join(root, SESSION_CONTROL_SKILL, file), 'utf8'),
  ));
  const served = `---
name: happier-sessions
description: Work with the person's coding Agents through Happier. Use it to find, start, message, wait for or check a Session, to see what an Agent did or is waiting for, or to pass on the person's answer to its question.
---

# Happier Sessions

${working.trim()}

${tools.trim()}
`;
  return [
    ...[skill, working, tools].map((content, index) => ({
      path: `openclaw/happier-session-control/skills/happier-session-control/${SESSION_CONTROL_FILES[index]}`, content,
    })),
    {
      path: 'apps/server/sources/app/api/routes/mcp/remoteMcpSessionsSkill.ts',
      content: `// AUTO-GENERATED from ${SESSION_CONTROL_SKILL}/references.
// Regenerate with: node scripts/generateBuiltInPrompts.mjs
export const REMOTE_MCP_SESSIONS_SKILL_NAME = "happier-sessions";
export const REMOTE_MCP_SESSIONS_SKILL_MARKDOWN: string = ${JSON.stringify(served)};
`,
    },
  ];
}

async function main() {
  const checkOnly = process.argv.slice(2).includes('--check');
  const paths = resolveBuiltInPromptsPaths();
  const [
    diagnoseSkillMarkdown,
    diagnoseRuntimeEvidenceMarkdown,
    diagnoseReportingMarkdown,
  ] = await Promise.all([
    readFile(paths.diagnoseSkillPath, 'utf8'),
    readFile(paths.diagnoseRuntimeEvidencePath, 'utf8'),
    readFile(paths.diagnoseReportingPath, 'utf8'),
  ]);
  const expected = renderBuiltInPromptsSource({
    diagnoseSkillMarkdown,
    diagnoseRuntimeEvidenceMarkdown,
    diagnoseReportingMarkdown,
  });

  const files = [
    { path: path.relative(repoRoot, paths.outputPath), content: expected },
    ...await renderSessionControlSkillFiles(),
  ];
  for (const file of files) {
    const target = path.join(repoRoot, file.path);
    if (await readFile(target, 'utf8').catch(() => null) === file.content) continue;
    if (checkOnly) {
      console.error(`${file.path} is stale. Run: node scripts/generateBuiltInPrompts.mjs`);
      process.exitCode = 1;
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
    console.log(`Generated ${file.path}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  await main();
}
