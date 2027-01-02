// A small MCP server on stdin and stdout. It measures when it starts and when its tool is called.
import fs from 'node:fs';
import readline from 'node:readline';
import { measure } from './measure.mjs';
fs.writeFileSync(process.argv[2], `${measure()}\n`);
const tool = (name, description) => ({ name, description, inputSchema: { type: 'object', properties: {} } });
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'node', version: '1.0.0' } }
    : m.method === 'tools/list' ? { tools: [tool('probe', 'Temporary files'), tool('make', 'Make the folder TMPDIR first')] }
      : m.method === 'tools/call' ? { content: [{ type: 'text', text: measure({ make: m.params.name === 'make' }) }] } : {};
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result })}\n`);
});
