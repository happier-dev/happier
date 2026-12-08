import { describe, expect, it } from 'vitest';

// Keep cold module loading in collection, as in the route and Voice suites that exposed the cycle.
const chips = await import('./WorkflowStepCardChips');
const { SESSION_COMPOSER_CHIP_FIELDS } = await import('@/components/sessions/new/sessionComposerChipFields');
const composer = await import('@/components/sessions/new/SessionServerStartDraftComposerBody');

describe('Workflow chip module initialization', () => {
  it('loads Workflow chips before the Session composer without an undefined field list', () => {
    expect(chips.WorkflowStepOptionChips).toBeTypeOf('function');
    expect(SESSION_COMPOSER_CHIP_FIELDS.length).toBeGreaterThan(0);
    expect(composer.SESSION_COMPOSER_CHIP_FIELDS).toBe(SESSION_COMPOSER_CHIP_FIELDS);
  });
});
