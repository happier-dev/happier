import type { MemoryDocVersionV1 } from './promptLibraryActionOperations.js';

export class MemoryDocFailureV1 extends Error {
  constructor(readonly code: string, readonly details?: Readonly<{ current: MemoryDocVersionV1 }>) {
    super(code);
    this.name = 'MemoryDocFailureV1';
  }
}
