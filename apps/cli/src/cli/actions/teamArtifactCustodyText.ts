import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, readArtifactKeyHandoffItemsV1, TeamArtifactCustodyReviewV1Schema,
  type TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

const itemList = (items: readonly TeamArtifactCustodyLossV1[]) => items.map(item => `  ${item.kind ?? 'item'} ${item.artifactId}`);
const encryptedItems = (count: number) => `${count} encrypted ${count === 1 ? 'item' : 'items'}`;

/** What locks after offboarding someone, read from the shared approval preview. */
export function describeTeamItemsLockedAfter(preview: unknown): readonly string[] {
  const review = TeamArtifactCustodyReviewV1Schema.safeParse(readRecord(preview).teamArtifactCustody).data;
  if (!review) return [];
  if (review.status === 'unavailable') return ['Could not check whether encrypted Team items will stay locked after this.'];
  return [...new Set(review.items.map(item => item.teamId))].flatMap(teamId => {
    const items = review.items.filter(item => item.teamId === teamId);
    return [`After this, nobody who manages ${review.teamNames[teamId] ?? 'the Team'} can open ${encryptedItems(items.length)}. ${
      items.length === 1 ? 'It opens' : 'They open'} again when the person who holds the key is back.`, ...itemList(items)];
  });
}

export function describeKeyHandoffRefusal(errorCode: string | undefined, details: unknown): string | undefined {
  if (errorCode !== ARTIFACT_KEY_HANDOFF_REQUIRED_V1) return undefined;
  const items = readArtifactKeyHandoffItemsV1(errorCode, details);
  return [`Only one Team manager can open ${items.length === 0 ? 'some encrypted Team items' : encryptedItems(items.length)}. ${
    'That person passes the key on by opening each one while another manager is in the Team. Deleting the items works too. Then try again.'}`,
  ...itemList(items)].join('\n');
}
