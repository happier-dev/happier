// tee.mjs <log> <program> [args]: starts the program and copies what goes in and out, line by line with times, to <log>
import { spawn } from 'node:child_process'; import fs from 'node:fs';
const [, , log, program, ...args] = process.argv;
const out = fs.openSync(log, 'a'); const t0 = Date.now();
const note = (dir, line) => fs.writeSync(out, JSON.stringify({ t: Date.now(), dir, ...(typeof line === 'string' ? { line } : line) }) + '\n');
note('start', { program, args, pid: process.pid });
const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'pipe'] });
note('child', { pid: child.pid });
const lines = (stream, dir, target) => { let rest = ''; stream.on('data', d => { target.write(d); rest += d; const parts = rest.split('\n'); rest = parts.pop(); for (const p of parts) note(dir, p); }); stream.on('end', () => { if (rest) note(dir, rest); if (dir === 'in') child.stdin.end(); }); };
lines(process.stdin, 'in', child.stdin); lines(child.stdout, 'out', process.stdout); lines(child.stderr, 'err', process.stderr);
child.stdin.on('error', () => {});
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { note('signal', { signal: s }); child.kill(s); });
child.on('close', (code, signal) => { note('exit', { code, signal }); if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); } else process.exit(code ?? 1); });
