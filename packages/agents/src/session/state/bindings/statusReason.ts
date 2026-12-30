import { z } from 'zod/mini';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readSessionAuthoredDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import type { SessionStateBinding } from '../_types.js';

/**
 * An annotation only; the metadata CAS owns replacement and clearing. A clear keeps its time, so an
 * older value the Session's Agent wrote in Agent state doesn't come back.
 */
export const sessionStatusReasonBinding: SessionStateBinding<'display.statusReason'> = {
  read: metadata => {
    const display = readSessionAuthoredDisplayV1(metadata.work);
    return { value: display?.statusReason ?? null, updatedAt: display?.statusReasonSetAt ?? null };
  },
  write: (metadata, update) => {
    const reason = z.nullable(z.string()).parse(update.value);
    const previousWork = readRecord(metadata.work);
    const statusReasonSetAt = update.updatedAt ?? Date.now();
    if (reason === null) {
      const { statusReason: _previous, ...work } = previousWork;
      return { ...metadata, work: { ...work, statusReasonSetAt } };
    }
    if (previousWork.statusReason === reason
      && typeof previousWork.statusReasonSetAt === 'number'
      && previousWork.statusReasonSetAt >= statusReasonSetAt) return metadata;
    return { ...metadata, work: { ...previousWork, statusReason: reason, statusReasonSetAt } };
  },
};

export const sessionStatusProgressBinding: SessionStateBinding<'display.statusProgress'> = {
  read: metadata => {
    const display = readSessionAuthoredDisplayV1(metadata.work);
    return { value: display?.statusProgress ?? null, updatedAt: display?.statusProgressSetAt ?? null };
  },
  readMutationBasis: metadata => readSessionAuthoredDisplayV1(metadata.work) ?? null,
  write: (metadata, { value, updatedAt }) => {
    const statusProgressSetAt = updatedAt ?? Date.now();
    const next = value === 'clear' ? sessionStatusReasonBinding.write(metadata, { value: null, updatedAt: statusProgressSetAt }) : metadata;
    const work = readRecord(next.work);
    if (value === null || value === 'clear') {
      const { statusProgress: _previous, ...remaining } = work;
      return { ...next, work: { ...remaining, statusProgressSetAt } };
    }
    const previousDisplay = readSessionAuthoredDisplayV1(work);
    const previous = previousDisplay?.statusProgress;
    if (previous?.done === value.done && previous.total === value.total && previous.label === value.label
      && (previousDisplay?.statusProgressSetAt ?? 0) >= statusProgressSetAt) return next;
    return { ...next, work: { ...work, statusProgress: value, statusProgressSetAt } };
  },
};
