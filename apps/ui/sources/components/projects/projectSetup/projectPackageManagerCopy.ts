import { ProjectPackageManagerVersionV1Schema, type ProjectPackageManagerVersionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

import { t } from '@/text';

export function readProjectPackageManagerVersion(details: unknown): ProjectPackageManagerVersionV1 | undefined {
    const parsed = ProjectPackageManagerVersionV1Schema.safeParse(
        details && typeof details === 'object' && 'packageManagerVersion' in details ? details.packageManagerVersion : undefined);
    return parsed.success ? parsed.data : undefined;
}

export function projectPackageManagerNote(facts: ProjectPackageManagerVersionV1): string {
    return facts.installedVersion
        ? t('projects.packageManager.note', { ...facts, installedVersion: facts.installedVersion })
        : t('projects.packageManager.unreadable', facts);
}

export function projectPackageManagerRefusal(facts: ProjectPackageManagerVersionV1): string {
    const reason = facts.installedVersion
        ? t('projects.packageManager.mismatch', { ...facts, installedVersion: facts.installedVersion })
        : t('projects.packageManager.unreadable', facts);
    return reason + ' ' + t('projects.packageManager.remedy', facts);
}
