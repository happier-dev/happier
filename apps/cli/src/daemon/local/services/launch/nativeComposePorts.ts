import { projectNativeComposeReview, type NativeComposeRuntimeReview } from '@/workspaces/projectSetup/nativeComposeReview';
import { readDockerPortBindings } from '@happier-dev/deployment-protocol/v1/machineServiceAdapters';

/** Warm and cold captures project Docker's effective bindings, including
 * ephemeral publications and exposed targets without a host binding, through
 * the same masked structural review. */
export function readNativeComposePorts(bindingsByContainer: readonly unknown[], redact: (value: string) => string):
    NativeComposeRuntimeReview['services'][number]['ports'] | null {
    const ports: { target: number; published: string | null; host_ip: string | null; protocol: string }[] = [];
    for (const published of bindingsByContainer) {
        const bindings = readDockerPortBindings(published);
        if (!bindings) return null;
        ports.push(...bindings);
    }
    return projectNativeComposeReview({ services: { service: { ports } } }, '', redact).services[0]!.ports;
}
