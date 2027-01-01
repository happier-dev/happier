import type { AutomationCheckChartRefV1 } from '@happier-dev/protocol/automations/automationTriggerDefinition';

type CheckChartColumns = Readonly<{
    chartArtifactId?: string | null;
    chartHeaderVersion?: number | null;
    chartBodyVersion?: number | null;
}>;

export function projectAutomationCheckChartRef(row: CheckChartColumns): AutomationCheckChartRefV1 | undefined {
    const { chartArtifactId, chartHeaderVersion, chartBodyVersion } = row;
    if (chartArtifactId && chartHeaderVersion && chartBodyVersion) {
        return { artifactId: chartArtifactId, revision: { headerVersion: chartHeaderVersion, bodyVersion: chartBodyVersion } };
    }
}

export function sameAutomationCheckChartRef(a: AutomationCheckChartRefV1 | undefined, b: AutomationCheckChartRefV1 | undefined): boolean {
    return a?.artifactId === b?.artifactId
        && a?.revision.headerVersion === b?.revision.headerVersion
        && a?.revision.bodyVersion === b?.revision.bodyVersion;
}
