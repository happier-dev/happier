import { describe, expect, it, vi } from 'vitest';
import type { SessionMetadata } from '@happier-dev/protocol';
import { HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';

import {
  createSummaryTextMetadataUpdater,
  summaryTextBinding,
} from './summaryText.js';
import { createSessionStateFieldMetadataUpdater } from './publishField.js';

describe('summaryTextBinding', () => {
  it('clears background title ownership when the person renames the Session', () => {
    const automatic = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Automatic title', updatedAt: 10, source: 'background_task',
    })({});
    expect(automatic).toEqual({ summary: { text: 'Automatic title', updatedAt: 10, source: 'background_task' } });
    const renamed = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'My title', updatedAt: 11,
    })(automatic);
    expect(renamed).toEqual({ summary: { text: 'My title', updatedAt: 11 } });
  });

  it('seeds a native title once and preserves an explicit title without publishing timestamp-only changes', () => {
    const nativeTitle = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Request to Reply OK', updatedAt: 200, staleBehavior: 'drop', preserveExistingValue: true,
    });
    const seeded = nativeTitle({});
    expect(seeded).toEqual({ summary: { text: 'Request to Reply OK', updatedAt: 200 } });
    expect(nativeTitle(seeded)).toBe(seeded);
    const renamed = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'My chosen title', updatedAt: 300,
    })(seeded);
    const laterNativeTitle = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Later native title', updatedAt: 400, staleBehavior: 'drop', preserveExistingValue: true,
    });
    expect(laterNativeTitle(renamed)).toBe(renamed);
    expect(renamed).toEqual({ summary: { text: 'My chosen title', updatedAt: 300 } });
  });

  it('preserves occupied canonical titles, including empty text, during native initialization', () => {
    const nativeTitle = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Fresh Agent title', updatedAt: 200, staleBehavior: 'drop', preserveExistingValue: true,
    });
    for (const text of ['', '   ']) {
      const metadata = { summary: { text, updatedAt: 1 } };
      expect(nativeTitle(metadata)).toBe(metadata);
    }
  });

  it('preserves a legacy Session name when a native Agent initializes its title', () => {
    const metadata: SessionMetadata = { name: 'Legacy title' };
    const nativeTitle = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Fresh Agent title', updatedAt: 200, staleBehavior: 'drop', preserveExistingValue: true,
    });
    expect(nativeTitle(metadata)).toBe(metadata);
    expect(createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Requested rename', updatedAt: 201,
    })(metadata)).toMatchObject({ summary: { text: 'Requested rename' } });
  });

  it('can seed a native title over an already stored Happier prompt echo', () => {
    const text = HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1.replace(/\s+/gu, ' ').slice(0, 200);
    const metadata = { summary: { text, updatedAt: 10 } };
    const nativeTitle = createSessionStateFieldMetadataUpdater('display.title', {
      title: 'Fresh Agent title', updatedAt: 20, staleBehavior: 'drop', preserveExistingValue: true,
    });
    expect(nativeTitle(metadata)).toEqual({ summary: { text: 'Fresh Agent title', updatedAt: 20 } });
  });

  describe.each(['binding', 'metadata updater'] as const)('zero-time title arbitration through %s', (entryPoint) => {
    const writeTitle = (metadata: SessionMetadata) => entryPoint === 'binding'
      ? summaryTextBinding.write(metadata, {
        value: { title: 'Older zero-time title', updatedAt: 0, staleBehavior: 'drop' },
      })
      : createSummaryTextMetadataUpdater({
        title: 'Older zero-time title', updatedAt: 0, staleBehavior: 'drop',
      })(metadata);

    it.each([
      { name: 'missing timestamp', summary: { text: 'Retained title' } },
      { name: 'non-finite timestamp', summary: { text: 'Retained title', updatedAt: Number.NaN } },
      { name: 'empty title text', summary: { text: '' } },
      { name: 'stored zero timestamp', summary: { text: 'Retained title', updatedAt: 0 } },
      { name: 'newer timestamp', summary: { text: 'Retained title', updatedAt: 1 } },
    ])('preserves a present title with $name', ({ summary }) => {
      const metadata = { summary };
      expect(writeTitle(metadata)).toBe(metadata);
    });

    it('accepts the first zero-time title when title text is absent', () => {
      expect(writeTitle({})).toEqual({
        summary: { text: 'Older zero-time title', updatedAt: 0 },
      });
    });
  });

  it('reads display.title from metadata summary text', () => {
    expect(summaryTextBinding.read({
      summary: {
        text: 'Existing title',
        updatedAt: 42,
      },
    })).toEqual({
      value: 'Existing title',
      updatedAt: 42,
    });
  });

  it('writes display.title without adding a new metadata key', () => {
    const metadata = summaryTextBinding.write(
      {
        existing: 'keep',
        summary: {
          text: 'Old',
          updatedAt: 100,
          provider: 'codex',
        },
      },
      { value: 'Renamed', updatedAt: 123 },
    );

    expect(metadata).toEqual({
      existing: 'keep',
      summary: {
        text: 'Renamed',
        updatedAt: 123,
        provider: 'codex',
      },
    });
    expect(metadata).not.toHaveProperty('title');
  });

  it('drops stale provider title candidates by default', () => {
    const updater = createSummaryTextMetadataUpdater({
      title: 'Provider stale',
      updatedAt: 4,
    });

    expect(updater({
      summary: {
        text: 'Current',
        updatedAt: 5,
      },
    })).toEqual({
      summary: {
        text: 'Current',
        updatedAt: 5,
      },
    });
  });

  it.each(['plain', 'timestamped'] as const)('bumps a stale manual title through the %s field binding', shape => {
    vi.useFakeTimers();
    vi.setSystemTime(10);
    try {
      const updater = createSessionStateFieldMetadataUpdater('display.title', shape === 'plain'
        ? 'Manual rename' : { title: 'Manual rename', updatedAt: 10 });
      const current = { summary: { text: 'Current', updatedAt: 20 } };
      const renamed = updater(current);
      expect(renamed).toEqual({ summary: { text: 'Manual rename', updatedAt: 21 } });
      expect(updater(renamed)).toBe(renamed);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bumps explicit local title writes when the candidate timestamp is stale', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10));

    try {
      const updater = createSummaryTextMetadataUpdater({
        title: 'Local rename',
        staleBehavior: 'bump-if-value-changed',
      });

      expect(updater({
        summary: {
          text: 'Current',
          updatedAt: 20,
        },
      })).toEqual({
        summary: {
          text: 'Local rename',
          updatedAt: 21,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('is available through the generic session state field updater', () => {
    const updater = createSessionStateFieldMetadataUpdater('display.title', 'Generic title');

    expect(updater({})).toEqual({
      summary: {
        text: 'Generic title',
        updatedAt: expect.any(Number),
      },
    });
  });
});
