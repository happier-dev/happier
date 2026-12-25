import { readAutomationDatabaseSubjectV1 } from '@happier-dev/plugin-sdk/automations';
import type { DatabaseDescriptorV1, DatabaseTargetsListResultV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

export function projectDatabaseDescriptor(descriptor: DatabaseDescriptorV1): DatabaseDescriptorV1 {
    return {
        ...descriptor,
        automationSubject: descriptor.automationSubject
            ?? readAutomationDatabaseSubjectV1(descriptor.placement.serverId, descriptor.target),
    };
}

export function projectDatabaseTargetsList(result: DatabaseTargetsListResultV1) {
    return projectNativeJsonValueForTransport({ ...result, targets: result.targets.map(projectDatabaseDescriptor) });
}
