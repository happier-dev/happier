import { PluginContextServiceError } from './errors';
import {
    createDaemonDatabaseWorkerWireCodec,
    decodeLineFrames,
    encodeDatabaseValue,
    encodeLine,
    type DaemonDatabaseWorkerResultLimits,
    type WireDatabaseValue,
    type WorkerRequest,
    type WorkerResponse,
    type WorkerResult,
} from './daemonDatabaseWorkerWire';

export type {
    DaemonDatabaseWorkerResultLimits,
    WireDatabaseValue,
    WorkerRequest,
    WorkerResponse,
    WorkerResult,
};

export {
    decodeLineFrames,
    encodeDatabaseValue,
    encodeLine,
};

const codec = createDaemonDatabaseWorkerWireCodec(
    (code, message) => new PluginContextServiceError(code, message),
);

export const workerProtocolError = codec.workerProtocolError;
export const decodeDatabaseValue = codec.decodeDatabaseValue;
export const encodeDatabaseRow = codec.encodeDatabaseRow;
export const decodeDatabaseRow = codec.decodeDatabaseRow;
export const decodeResponse = codec.decodeResponse;
