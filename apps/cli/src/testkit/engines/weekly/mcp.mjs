// A small tool server: ok answers, boom reports an error, die ends the server in the middle of the call, slow never answers. MODE=dead: ends at once.
import { createInterface } from 'node:readline';
if (process.env.MODE === 'dead') { console.error('probe server: no database'); process.exit(3); }
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
createInterface({ input: process.stdin }).on('line', l => { let m; try { m = JSON.parse(l); } catch { return; }
  if (m.method === 'initialize') say(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '1' } });
  else if (m.method === 'tools/list') say(m.id, { tools: ['ok', 'boom', 'die', 'slow'].map(name => ({ name, description: `Probe ${name}`, inputSchema: { type: 'object', properties: {} } })) });
  else if (m.method === 'tools/call') { const n = m.params.name; if (n === 'die') { process.exit(4); } if (n === 'slow') return; say(m.id, n === 'boom' ? { isError: true, content: [{ type: 'text', text: 'BOOMTEXT the database is locked' }] } : { content: [{ type: 'text', text: 'OKTEXT' }] }); }
  else if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'no such method' } }) + '\n'); });
