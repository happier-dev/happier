import { parseDeepSecExportFinding, record, type DeepSecExportFinding } from './exportOutput.js';

const resolvedVerdicts = new Set(['fixed', 'false-positive', 'accepted-risk', 'duplicate']);

function properties(value: unknown): Record<string, unknown> {
  const object = record(value);
  if (!object) throw new Error('Invalid DeepSec record');
  return object;
}

function propertyList(value: unknown): Record<string, unknown>[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('Invalid DeepSec record list');
  return value.map(properties);
}

function ownerLines(file: Record<string, unknown>): { owners: string[]; credits: string[] } {
  const git = record(file.gitInfo);
  const ownership = record(git?.ownership);
  const teams = propertyList(ownership?.escalationTeams);
  const oncall = teams.map(team => record(team.current_oncall)).filter(person => person?.email);
  const managers = teams.map(team => record(team.manager)).filter(person => person?.email);
  const contributors = propertyList(ownership?.contributors).slice(0, 5);
  const committers = propertyList(git?.recentCommitters).slice(0, 5);
  const assignee = [
    { email: oncall[0]?.email, via: 'oncall' },
    { email: managers[0]?.email, via: 'manager' },
    { email: contributors[0]?.email, via: 'top-contributor' },
    { email: committers[0]?.email, via: 'last-committer' },
  ].find(candidate => candidate.email);
  const owners: string[] = [];
  if (assignee || teams.length || oncall.length) {
    owners.push('', '## Owners');
    if (assignee) owners.push('', `**Suggested assignee:** \`${String(assignee.email)}\` _(via ${assignee.via})_`);
    if (teams.length) owners.push('', '**Teams:**',
      ...teams.slice(0, 3).map(team => `- ${String(team.name)} (\`${String(team.slug)}\`)`));
    if (oncall.length) owners.push('', '**Current on-call:**', ...oncall.slice(0, 3).map(person => {
      const login = person?.github_username;
      const link = login ? ` • [@${String(login)}](https://github.com/${String(login)})` : '';
      return `- ${String(person?.name)} <${String(person?.email)}>${link}`;
    }));
    if (managers.length) owners.push('', '**Managers:**',
      ...managers.slice(0, 3).map(person => `- <${String(person?.email)}>`));
  }
  const credits: string[] = [];
  if (contributors.length) credits.push('', '## Top contributors', '', ...contributors.map(person => {
    if (typeof person.score !== 'number') throw new Error('Invalid DeepSec contributor score');
    return `- ${String(person.name)} <${String(person.email)}> (score: ${person.score.toFixed(2)})`;
  }));
  if (committers.length) credits.push('', '## Recent committers (`git log`)', '', ...committers.map(person => {
    if (typeof person.date !== 'string') throw new Error('Invalid DeepSec commit date');
    return `- ${String(person.name)} <${String(person.email)}> (${person.date.slice(0, 10)})`;
  }));
  return { owners, credits };
}

function fileHeading(repoUrl: string | undefined, filePath: string, lines: readonly unknown[]): string {
  let link = `\`${filePath}\``;
  if (repoUrl) {
    const base = repoUrl.replace(/\/+$/u, '').replace(/\/blob\/[^/]+$/u, '');
    const branch = /\/blob\/([^/]+)/u.exec(repoUrl)?.[1] ?? 'main';
    const first = lines[0];
    const last = lines.at(-1);
    const anchor = first === last ? `#L${String(first)}` : `#L${String(first)}-L${String(last)}`;
    link = `[${link}](${base}/blob/${branch}/${filePath}${anchor})`;
  }
  return `**File:** ${link} (lines ${lines.join(', ')})`;
}

/** Project completed FileRecords into DeepSec 2.3.16's export shape.
 * The regular exporter remains responsible for the complete final read. */
export function projectDeepSecRecordFindings(file: Record<string, unknown>, projectId: string,
  repoUrl: string | undefined): readonly DeepSecExportFinding[] {
  const filePath = file.filePath;
  if (typeof filePath !== 'string') throw new Error('Invalid DeepSec file path');
  const findings = propertyList(file.findings).filter(finding => {
    const verdict = record(finding.revalidation)?.verdict;
    return typeof verdict !== 'string' || !resolvedVerdicts.has(verdict);
  });
  if (!findings.length) return [];
  const { owners, credits } = ownerLines(file);
  return findings.map(finding => {
    const { severity, title, lineNumbers, vulnSlug, confidence, description, recommendation } = finding;
    if (typeof severity !== 'string' || typeof title !== 'string' || !Array.isArray(lineNumbers)
      || typeof description !== 'string' || typeof recommendation !== 'string') throw new Error('Invalid DeepSec finding');
    const parts = [
      fileHeading(repoUrl, filePath, lineNumbers),
      `**Project:** ${projectId}`,
      `**Severity:** ${severity}  •  **Confidence:** ${String(confidence)}  •  **Slug:** \`${String(vulnSlug)}\``,
      ...owners,
      '', '## Finding', '', description,
      '', '## Recommendation', '', recommendation,
    ];
    const revalidation = record(finding.revalidation);
    if (revalidation) parts.push('', '## Revalidation', '', `**Verdict:** ${String(revalidation.verdict)}`, '',
      revalidation.reasoning === undefined || revalidation.reasoning === null ? '' : String(revalidation.reasoning));
    return parseDeepSecExportFinding({
      title: `[${severity}] ${title}`, severity, description: [...parts, ...credits].join('\n'),
      metadata: { filePath, lineNumbers, vulnSlug },
    });
  });
}
