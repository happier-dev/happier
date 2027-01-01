// Captured from Home's serializeAccessibleMachineRow in machineSerialization.access.spec.ts
// for a persistent Machine with legacy owner content and omitBodies enabled.
const machine = {
  "id": "owning-machine",
  "managedMachineRef": null,
  "managedInputRuntime": null,
  "devcontainerChild": null,
  "deploymentApp": null,
  "kind": "persistent",
  "storageMode": "e2ee",
  "metadata": null,
  "metadataVersion": 4,
  "daemonState": null,
  "daemonStateVersion": 8,
  "dataEncryptionKey": null,
  "keyBasis": {
    "dataEncryptionKey": null,
    "metadataVersion": 4,
    "daemonStateVersion": 8
  },
  "runnerContentKeyBinding": null,
  "installationId": null,
  "installationPublicKey": null,
  "contentPublicKeyFingerprint": null,
  "operationProtocolCapabilities": null,
  "operationProtocolCapabilitiesRevision": null,
  "replacedByMachineId": null,
  "replacedAt": null,
  "replacementReason": null,
  "replacementSource": null,
  "replacementActorUserId": null,
  "seq": 1,
  "active": true,
  "activeAt": 3,
  "presenceProtocolVersion": 1,
  "revokedAt": null,
  "createdAt": 1,
  "updatedAt": 2,
  "access": {
    "custodian": {
      "accountId": "custodian",
      "displayName": "Alice"
    },
    "role": "use",
    "resourceMode": "e2ee",
    "accessState": "ready",
    "effectiveAccessClass": "full",
    "sessionStart": "scoped"
  }
} as const;

export const machinePublication = { machine };

export const machinePublicationWithNewField = [
  { path: 'response', data: { ...machinePublication, zzNewField: true } },
  { path: 'machine', data: { machine: { ...machine, zzNewField: true } } },
  { path: 'machine.access', data: { machine: { ...machine, access: { ...machine.access, zzNewField: true } } } },
  { path: 'machine.access.custodian', data: {
    machine: { ...machine, access: { ...machine.access, custodian: { ...machine.access.custodian, zzNewField: true } } },
  } },
] as const;
