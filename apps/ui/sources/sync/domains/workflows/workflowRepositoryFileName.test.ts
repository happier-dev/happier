import { expect, it } from 'vitest';
import { workflowRepositoryFileName } from './workflowRepositoryFileName';

it.each([
  ['Renaming keeps the filter’s results', 'renaming-keeps-the-filters-results.yaml'],
  ["Don't lose the café", 'dont-lose-the-cafe.yaml'],
  ['保存', 'workflow-2.yaml'],
])('keeps the words of %s whole and avoids a name already given', (title, fileName) => {
  expect(workflowRepositoryFileName(title, new Set(['workflow.yaml']))).toBe(fileName);
});
