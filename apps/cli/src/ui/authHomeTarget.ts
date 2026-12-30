import { HomeTargetResolutionError, type ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';

import { configuration } from '@/configuration';
import { resolveCliHomeTarget, resolveCurrentCliHomeTargetWithProfile, type CliKeptHomeEnrollment } from '@/server/homeTarget';

export async function resolveTerminalAuthHomeSelection(): Promise<Readonly<{
    target: ResolvedHomeTarget;
    keptEnrollment: CliKeptHomeEnrollment | null;
}> | null> {
    try {
        const { target, keptEnrollment } = await resolveCurrentCliHomeTargetWithProfile();
        return target.descriptor
            ? { target, keptEnrollment }
            : { target: await resolveCliHomeTarget({ kind: 'https_url', url: configuration.apiServerUrl }),
                keptEnrollment: keptEnrollment?.applicationUrl === configuration.apiServerUrl ? keptEnrollment : null };
    } catch (error) {
        console.log(error instanceof HomeTargetResolutionError
            ? `${error.code}: ${error.message}`
            : 'The selected Home address is invalid. Use HTTPS or HTTP on this computer or a private network.');
        return null;
    }
}

export async function resolveTerminalAuthHomeTarget(): Promise<ResolvedHomeTarget | null> {
    return (await resolveTerminalAuthHomeSelection())?.target ?? null;
}
