import { buildRemoteStackInlineCommand, remoteStackControlImports, resolveRemoteStackStatePaths } from './remote_commands.mjs';
import { resolveStackServicePortReservationDir } from '../stack/runtime_ports.mjs';

// Probe on the service host, using the same selector as the controller. The
// caller must complete native retirement before asking to reuse this choice.
export function buildRemoteServicePortSelectionCommand(target, { stackName, runtimeMode = 'source', service = 'server', startPort, preferredServerPort, reservedPorts = [] }) {
  // Every Stack on this target root shares one reservation directory.
  const paths = resolveRemoteStackStatePaths(target, { stackName, runtimeMode });
  const reservationDir = resolveStackServicePortReservationDir(paths.stackStorageDir);
  const expression = [
    '(async () => {',
    ...remoteStackControlImports(target, { ...paths, runtimeMode, controlComponent: 'server' }),
    "const {selectStackServicePortOnHost} = await importStackControl('apps/stack/scripts/utils/stack/runtime_ports.mjs');",
    'let allocation;',
    `const port = await selectStackServicePortOnHost({reservationDir: ${JSON.stringify(reservationDir)}, stackName: ${JSON.stringify(paths.stackName)}, service: ${JSON.stringify(service)}, startPort: ${JSON.stringify(startPort)}, preferredServerPort: ${JSON.stringify(preferredServerPort)}, reservedPorts: new Set(${JSON.stringify(reservedPorts)}), onPortChange: change => { allocation = change; }});`,
    'process.stdout.write(JSON.stringify(allocation ?? {port}));',
    '})().catch(error => { console.error(error); process.exit(1); });',
  ].join('\n');
  return buildRemoteStackInlineCommand(target, runtimeMode, expression);
}
