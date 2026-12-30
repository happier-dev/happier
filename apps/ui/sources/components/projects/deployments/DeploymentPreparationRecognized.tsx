import * as React from 'react';
import type { ProjectDefinitionDetectionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeDetectedApplicationStack } from '@/components/projects/sources/detectedApplicationStack';
import { t } from '@/text';
import { deploymentActionRefusalRemedy } from './deploymentPresentation';

export type RecognizedRepositoryFacts = Readonly<Pick<ProjectDefinitionDetectionV1, 'rootFiles' | 'environmentExample' | 'healthPath' | 'staticOutputDirectory'> & {
    applications: NonNullable<ProjectDefinitionDetectionV1['applications']>;
    partial: boolean;
}>;

export type RecognizedRepositoryRead = Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'failed'; code: string }>
    | Readonly<{ status: 'ready'; facts: RecognizedRepositoryFacts }>;

const SECTION_ID = 'project-deployments.prepare.recognized';

export function DeploymentPreparationRecognized({ read, onRetry }: Readonly<{
    read: RecognizedRepositoryRead | null;
    onRetry?: () => void;
}>) {
    if (!read) return null;
    if (read.status === 'loading') return <ItemGroup testID={SECTION_ID} title={t('projects.deployments.preparation.recognized')}>
        <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
    </ItemGroup>;
    if (read.status === 'failed') {
        // This read asks the checkout's own computer: its target is that computer, never a linked deployment target.
        const machineNotAnswering = read.code === 'target_unavailable' || read.code === 'machine_unavailable';
        return <ItemGroup testID={SECTION_ID} title={t('projects.deployments.preparation.recognized')}>
            <SurfaceStateCard testID={`${SECTION_ID}.failed`} size="line" kind="error"
                title={t(machineNotAnswering ? 'errors.machineNotAnswering' : 'projects.deployments.unavailableTitle')}
                reason={machineNotAnswering ? undefined : deploymentActionRefusalRemedy(read.code)} diagnosticCode={read.code}
                action={onRetry ? { label: t('common.retry'), onPress: onRetry } : undefined} />
        </ItemGroup>;
    }

    const { applications, rootFiles, environmentExample, healthPath, partial } = read.facts;
    const unknown = t('common.unknown');
    const files = [
        { key: 'dockerfile', label: 'Dockerfile', status: rootFiles?.dockerfile },
        { key: 'compose', label: 'Compose', status: rootFiles?.compose },
        { key: 'environment-example', label: '.env.example', status: environmentExample },
    ];
    const stacks = applications.map(app => describeDetectedApplicationStack(app));
    // A partial read that learned nothing is one fact, not a column of Unknowns: the line that explains it stands alone.
    const nothingRead = partial && !healthPath && files.every(file => file.status !== 'present' && file.status !== 'absent')
        && applications.every((app, index) => stacks[index] === null && app.port === null);
    if (nothingRead) return <ItemGroup testID={SECTION_ID} title={t('projects.deployments.preparation.recognized')}>
        <Item testID={`${SECTION_ID}.unread`} mode="info" title={t('projects.deployments.preparation.recognizedPartial')} showChevron={false} />
    </ItemGroup>;
    return <ItemGroup testID={SECTION_ID} title={t('projects.deployments.preparation.recognized')}
        description={partial ? t('projects.deployments.preparation.recognizedPartial') : undefined}>
        {applications.length === 0 ? <Item testID={`${SECTION_ID}.none`} mode="info"
            title={t('projects.deployments.preparation.recognizedNone')} showChevron={false} /> : null}
        {/* One line per fact, like the rows below it: the file, then what it runs and where it listens. */}
        {applications.map((app, index) => {
            const facts = [stacks[index], app.port === null ? null : t('projects.deployments.preparation.listensOn', { port: app.port })]
                .filter((fact): fact is string => typeof fact === 'string');
            return <Item key={app.file} testID={`${SECTION_ID}.${app.file}`} mode="info" title={app.file}
                detail={facts.length > 0 ? facts.join(' · ') : unknown} showChevron={false} />;
        })}
        <Item testID={`${SECTION_ID}.health-path`} mode="info" title={t('projects.deployments.preparation.healthPath')}
            detail={healthPath ?? unknown} showChevron={false} />
        {files.map(file => <Item key={file.key} testID={`${SECTION_ID}.${file.key}`} mode="info" title={file.label}
            detail={file.status === 'present' ? t('projects.deployments.preparation.filePresent')
                : file.status === 'absent' ? t('projects.deployments.preparation.fileAbsent') : unknown}
            showChevron={false} />)}
    </ItemGroup>;
}
