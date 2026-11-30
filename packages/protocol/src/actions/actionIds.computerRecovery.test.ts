import { describe, expect, it } from 'vitest';
import { isComputerRecoveryActionIdV1 } from './actionIds';

describe('Computer recovery Actions', () => {
  it('preserves inspection and retirement when a provider is unavailable, excluding new work', () => {
    for (const id of ['computer.target.get', 'computer.control.status', 'computer.control.interrupt', 'computer.control.handBack', 'computer.target.close']) {
      expect(isComputerRecoveryActionIdV1(id)).toBe(true);
    }
    for (const id of ['computer.target.select', 'computer.input', 'computer.capture', 'computer.recording.start']) {
      expect(isComputerRecoveryActionIdV1(id)).toBe(false);
    }
  });
});
