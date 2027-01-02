import { describe, expect, it } from 'vitest';
import { resolveHappierDistinguishingFolders } from './distinguishingFolders.js';

describe('the folders that tell two files of one name apart', () => {
  it.each([
    ['a/letter.docx', ['b/letter.docx'], 'a'],
    ['shop/2026/letter.docx', ['shop/2025/letter.docx'], '2026'],
    ['north/2026/letter.docx', ['south/2026/letter.docx'], 'north/2026'],
    ['a/letter.docx', ['a/prices.xlsx', 'a/letter.docx'], ''],
    ['letter.docx', ['a/letter.docx'], ''],
    ['2026/letter.docx', ['a/2026/letter.docx'], '2026'],
  ])('%s beside %j', (path, others, folders) => {
    expect(resolveHappierDistinguishingFolders(path, others)).toBe(folders);
  });
});
