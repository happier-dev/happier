import { readDeclaredPackageAssetsV1 } from '@happier-dev/protocol/plugins/availability';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { CONTRIBUTION } from './schemas.js';
import { ACCOUNT_ID, ACCOUNT_PURPOSE } from '../account.js';

// Projected from manifest.ts, machine/schemas.ts and machine/kinds.ts at c64d75a17e2^.
const historicalLaunchSchema = { anyOf: [
    {"type": "object", "properties": {"kind": {"const": "vm"}, "size": {"anyOf": [{"const": "2-4"}, {"const": "4-8"}, {"const": "4-16"}, {"const": "4-32"}]}, "region": {"anyOf": [{"const": "us"}, {"const": "eu"}, {"const": "ap-south"}]}}, "required": ["kind", "size", "region"], "additionalProperties": false},
    {"type": "object", "properties": {"kind": {"const": "default"}, "size": {"anyOf": [{"const": "2-4"}, {"const": "4-8"}, {"const": "4-16"}, {"const": "4-32"}]}, "region": {"const": "us"}}, "required": ["kind", "size", "region"], "additionalProperties": false},
    {"type": "object", "properties": {"kind": {"const": "performance"}, "size": {"anyOf": [{"const": "2-4"}, {"const": "4-8"}, {"const": "4-16"}, {"const": "4-32"}]}, "region": {"anyOf": [{"const": "us"}, {"const": "eu"}, {"const": "ap-south"}]}}, "required": ["kind", "size", "region"], "additionalProperties": false},
] };

export const historicalAgent37Provisioner = MachineProvisionerContributionV1Schema.parse({
    id: "agent37",
    title: "Agent37",
    icon: "cloud",
    resourceKind: "agent37-instance",
    enrollmentRole: "sandbox",
    kindTitle: "Linux machine",
    description: "Persistent Linux machines on Agent37.",
    launchSchema: { $schema: "http://json-schema.org/draft-07/schema#", ...historicalLaunchSchema },
    resourceSchema: {"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "properties": {"instanceId": {"type": "string", "pattern": "^[a-z0-9]{10}$"}, "managedId": {"type": "string", "minLength": 1, "pattern": "\\S"}, "kind": {"anyOf": [{"const": "vm"}, {"const": "default"}, {"const": "performance"}]}, "size": {"anyOf": [{"const": "2-4"}, {"const": "4-8"}, {"const": "4-16"}, {"const": "4-32"}]}, "region": {"anyOf": [{"const": "us"}, {"const": "eu"}, {"const": "ap-south"}]}}, "required": ["instanceId", "managedId", "kind", "size", "region"], "additionalProperties": false},
    schemaVersion: 1,
    platforms: ["darwin", "linux", "win32"],
    browserReachable: false,
    prerequisites: [],
    billing: {"location": "cloud", "stoppedBilling": "not-billed", "storageCharges": [{"label": "Retained disk, including while stopped", "amount": "0.09", "currency": "USD", "unit": "GB-month", "source": "https://www.agent37.com/docs/agents-api/instance-sizing", "observedAt": 1793836800000}]},
    retention: {"supportedIntents": ["start", "stop", "delete"]},
    actions: {"check": "check", "options": "options", "acquire": "acquire", "bootstrap": "bootstrap", "inspect": "inspect", "power": "power", "destroy": "destroy"},
    resourceIdPath: "instanceId",
    bootstrapTransport: {"kind": "native", "exec": "exec", "putFile": "put-file"},
    reconciliation: {"nativeOperationSchema": {"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "properties": {"kind": {"const": "acquire"}, "managedId": {"type": "string", "minLength": 1, "pattern": "\\S"}, "launch": historicalLaunchSchema}, "required": ["kind", "managedId", "launch"], "additionalProperties": false}, "action": "reconcile"},
});

export function createHistoricalAgent37Machine(homeId: string, accountId: string) {
    const provider = CONTRIBUTION;
    const launch = { provider, schemaVersion: 1, name: 'November guest',
        choices: { kind: 'vm', size: '2-4', region: 'us' },
        credentials: [{ purpose: { consumer: provider, purpose: ACCOUNT_PURPOSE },
            account: { service: { pluginId: provider.pluginId, localId: ACCOUNT_ID }, accountId: 'original-agent37-account' } }] };
    const provisioner = historicalAgent37Provisioner;
    const retention = { kind: 'until-delete' } as const;
    return ManagedMachineFullV1Schema.parse({ id: 'november-agent37', homeId, custodianAccountId: accountId, launch,
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 2,
        resource: { contributionRef: provider, schemaVersion: 1,
            value: { instanceId: '0123456789', managedId: 'november-agent37', ...launch.choices } },
        retention, wakeOnAcceptedMessage: false,
        reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
            retentionCapabilities: provisioner.retention, retention, wakeOnAcceptedMessage: false } });
}

export function fakeAgent37PackageAssetArchive(manifest: unknown) {
    const resources = readDeclaredPackageAssetsV1(manifest);
    if (!resources) throw new Error('Invalid Agent37 manifest');
    return { archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
        resources: resources.map(asset => ({ ...asset, byteSize: 1, digestSha256: `sha256:${'c'.repeat(64)}` })) };
}
