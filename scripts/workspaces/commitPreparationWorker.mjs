#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { workerPrepareCommitGate } from './commitPackageTypecheck.mjs';

try {
  process.exitCode = await workerPrepareCommitGate(process.argv.slice(2), fileURLToPath(import.meta.url));
} catch (error) {
  console.error(error.message);
  process.exitCode = error.exitCode ?? 2;
}
