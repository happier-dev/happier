// Invoked by the native acquisition regression test on Linux and Windows.
import { request } from 'node:http';
import { readHomeCarrierAdmissionHeaders } from '@/utils/proxy/homeCarrierAdmission';
import { createHomeCarrierOrigin } from './homeCarrierOrigin.ts';

const carrier = await createHomeCarrierOrigin(process.argv[2]);
const client = request(carrier.origin, { method: 'POST', agent: false,
  headers: readHomeCarrierAdmissionHeaders(carrier.origin) });
client.on('error', () => {}); // Deliberate caller abandonment.
client.write('unfinished-request-body');
// Rust retains stdin until native streams_finished proves caller abandonment.
const nativeFinished = new Promise(resolve => process.stdin.once('end', resolve));
process.stdin.once('data', () => client.destroy());
process.stdout.write('ready\n');
await new Promise(resolve => client.once('close', resolve));
await nativeFinished;
await carrier.release();
process.stdin.destroy();
