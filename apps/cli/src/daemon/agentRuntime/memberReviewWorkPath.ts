import { join } from 'node:path';
import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';

export function resolveMemberReviewWorkRoot(memberHome: string, key: string): string {
    return join(resolveHappyHomeDirFromEnvironment({ HOME: memberHome }), 'review-work', key);
}
