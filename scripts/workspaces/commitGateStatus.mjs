export const COMMIT_GATE_EXIT = Object.freeze({ refused: 10, incomplete: 11, unavailable: 75 });

export function reportCommitPublicationSegment(segment, details) {
  const at = new Date().toISOString();
  console.error(`HAPPIER_COMMIT_PUBLICATION_SEGMENT\t${JSON.stringify({ at, segment, ...details })}`);
}
