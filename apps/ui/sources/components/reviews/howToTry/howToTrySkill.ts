import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { WORKTREE_RELATIVE_PARENT_DIR } from '@happier-dev/protocol/scm/worktreeName';

import { deriveRepositoryName } from '@/components/projects/starters/newAppDraft';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { leafFolderName } from '@/utils/path/pathUtils';

/** The repository's own name: its host's, else the folder of its main checkout. */
export function howToTryRepository(directory: string, snapshot: Pick<ScmWorkingSnapshot, 'repo' | 'hostingProvider'> | null = null): string {
  const main = snapshot?.repo.worktrees?.find(worktree => worktree.isMain)?.path ?? snapshot?.repo.rootPath ?? directory;
  // A checkout that Happier made lies inside its repository.
  const folder = main.replace(/\\/g, '/').split(`/${WORKTREE_RELATIVE_PARENT_DIR}/`)[0];
  return leafFolderName(snapshot?.hostingProvider?.nameWithOwner) ?? leafFolderName(folder) ?? 'app';
}

/** Where the next tester or agent finds it: the skill of the repository itself. */
export const howToTryFolder = (repository: string): string => `.agents/skills/try-${deriveRepositoryName(repository) || 'app'}`;
export const howToTryPath = (repository: string): string => `${howToTryFolder(repository)}/SKILL.md`;
export const howToTryTitle = (repository: string): string => repository.charAt(0).toUpperCase() + repository.slice(1);

type Fact = Readonly<{ heading: string; line: string; /** A file that says this already doesn't need the line. */ says: string }>;

const parseUrl = (url: string | undefined): URL | null => url && URL.canParse(url) ? new URL(url) : null;

/**
 * What the testers' reports prove about trying the app. Only facts the host recorded: the address, the first page, the
 * saved sign-in by its name, the screens, and the tester's setup instructions cleared by the report owner.
 */
function readFacts(reports: readonly ReviewTryItReportV1[]): readonly Fact[] {
  const facts = new Map<string, Fact>();
  const add = (fact: Fact) => { if (!facts.has(fact.says)) facts.set(fact.says, fact); };
  for (const report of reports) {
    if (report.howToTry) add({ heading: 'What the tester did', says: report.howToTry, line: report.howToTry });
    const first = parseUrl(report.steps.find(step => step.pageUrl)?.pageUrl);
    const origin = report.appOrigin ?? first?.origin;
    if (origin) add({ heading: 'Start', says: origin, line: `- ${report.appName ? `**${report.appName}** answers` : 'The app answers'} at ${origin}. Use it when it is already running.` });
    if (first && first.origin === origin && first.pathname !== '/') add({ heading: 'Start', says: `${origin}${first.pathname}`, line: `- Begin at ${origin}${first.pathname}.` });
  }
  for (const { signInName } of reports) {
    if (signInName) add({ heading: 'Sign in', says: signInName, line: `- Use the **${signInName}** browser profile. It keeps the sign-in, so no password belongs in this file.` });
  }
  for (const { viewport } of reports.flatMap(report => report.targets)) {
    if (viewport) add({ heading: 'Good to know', says: `${viewport.width} × ${viewport.height}`, line: `- It was tried at ${viewport.width} × ${viewport.height}.` });
  }
  return [...facts.values()];
}

/** A line under its heading: directly below the one the file has, else with a heading of its own at the end. */
function addLines(text: string, heading: string, lines: readonly string[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const rows = text.split(eol);
  const added = lines.join('\n').replace(/\r?\n/g, eol);
  const at = rows.findIndex(row => row.trim().toLowerCase() === `## ${heading.toLowerCase()}`);
  if (at === -1) return `${text}${text.endsWith(eol) ? '' : eol}${eol}## ${heading}${eol}${eol}${added}${eol}`;
  const hasBlankLine = at + 1 < rows.length - 1 && rows[at + 1]?.trim() === '';
  const below = at + (hasBlankLine ? 2 : 1);
  return [...rows.slice(0, below), added, ...rows.slice(below)].join(eol);
}

/** The file this proposes. One that is there already keeps every line; only what it doesn't say yet is added. */
export function proposeHowToTry(input: Readonly<{ repository: string; reports: readonly ReviewTryItReportV1[]; existing: string | null }>): string {
  const title = howToTryTitle(input.repository);
  const start = input.existing ?? `---\nname: ${howToTryFolder(input.repository).split('/').at(-1)}\ndescription: ${JSON.stringify(`How to run, sign in to and try the ${title} app`)}\n---\n\n# Trying ${title}\n`;
  const existingLines = start.replaceAll('\r\n', '\n');
  const missing = readFacts(input.reports).filter(fact => !existingLines.includes(fact.says));
  return [...new Set(missing.map(fact => fact.heading))]
    .reduce((text, heading) => addLines(text, heading, missing.filter(fact => fact.heading === heading).map(fact => fact.line)), start);
}
