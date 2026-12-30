import { describe, expect, it } from 'vitest';

import { normalizeBashResult } from './execute';

describe('normalizeBashResult (Kilo ACP shapes)', () => {
  it('maps { output, metadata.exit } to canonical { stdout, exit_code }', () => {
    const normalized = normalizeBashResult({
      output: 'TRACE_OK\n',
      metadata: { exit: 0, output: 'TRACE_OK\n', truncated: false },
    });

    expect(normalized.stdout).toBe('TRACE_OK\n');
    expect(normalized.exit_code).toBe(0);
  });

  it('prefers top-level output over metadata.output when both exist', () => {
    const normalized = normalizeBashResult({
      output: 'from-output',
      metadata: { output: 'from-metadata', exit: 7 },
    });

    expect(normalized.stdout).toBe('from-output');
    expect(normalized.exit_code).toBe(7);
  });

  const taggedOutput = '<return-code>23</return-code>\n<output>\nhello\nworld\n</output>';
  it.each([
    { format: 'text', output: taggedOutput },
    { format: 'record', output: { output: taggedOutput } },
  ])('extracts tagged return-code and output from legacy $format results', ({ output }) => {
    const normalized = normalizeBashResult(output);
    expect(normalized.exit_code).toBe(23);
    expect(normalized.stdout).toBe('hello\nworld');
  });

  it('extracts stdout from ACP content block arrays', () => {
    const normalized = normalizeBashResult([
      {
        type: 'content',
        content: {
          type: 'text',
          text: 'leeroy\n',
        },
      },
    ]);

    expect(normalized.stdout).toBe('leeroy\n');
  });
});
