import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { t } from '@/text';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

/**
 * A Crew that would start in a home folder nobody picked says so before Send: several agents get all of it. It never
 * blocks (the status beside it already names the Crew), and a folder the person chose (the home folder too) needs no word.
 */
export function crewHomeFolderNotice(input: Readonly<{
    crew: Pick<CrewArtifactV1, 'members'> | null;
    path: string;
    homeDir: string | null | undefined;
    picked: boolean;
}>): string | null {
    if (!input.crew || input.picked || !input.homeDir || !input.path.trim()
        || formatPathRelativeToHome(input.path, input.homeDir) !== '~') return null;
    return t('newSession.crewStart.wholeHomeFolder', { count: input.crew.members.length + 1 });
}
