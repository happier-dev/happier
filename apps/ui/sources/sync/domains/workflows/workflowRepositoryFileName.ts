/**
 * The file name a Workflow's title becomes in its repository, different from the names already given. An apostrophe or
 * an accent leaves its word whole ("the filter’s results" is `the-filters-results.yaml`).
 */
export function workflowRepositoryFileName(title: string, taken?: ReadonlySet<string>): string {
  const stem = title.normalize('NFKD').replace(/[\u0300-\u036f'‘’ʼ＇]/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workflow';
  let candidate = `${stem}.yaml`;
  for (let count = 2; taken?.has(candidate); count += 1) candidate = `${stem}-${count}.yaml`;
  return candidate;
}
