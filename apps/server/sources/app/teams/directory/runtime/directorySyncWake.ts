import { publishHomeWorkerWake } from "@/app/workers/homeWorkerWake";

/** Wakes the directory worker in this process and, with Redis, in the others. Durable `manualSyncRequestedAt` remains the source of truth. */
export function requestEnterpriseIdentitySyncNudge(): void {
    publishHomeWorkerWake("directory");
}
