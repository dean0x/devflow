const { createServer } = require('node:http');
const { readFileSync, realpathSync } = require('node:fs');
const { resolve } = require('node:path');

const { version } = require('./package.json');
const argv = process.argv.slice(2);
const home = resolve(__dirname, '../../../home');
if (!process.env.HOME || realpathSync(process.env.HOME) !== home) {
  throw new Error('The picker fixture requires its own scratch HOME');
}

function reply(value) {
  process.stdout.write(JSON.stringify(value) + '\n');
}

function model(provider, family, resolvedId, modelLine = family, bareName = family, billing = 'subscription') {
  return { provider, family, resolvedId, modelLine, bareName, billing, routedName: `${provider}:${family}`,
    efforts: [], picker: true, routable: true, retired: false };
}

switch (argv.join(' ')) {
  case '--version':
    process.stdout.write(`${version}\n`);
    break;
  case 'models --json --schema-version 4':
    reply({ kind: 'models', schemaVersion: 4, client: 'claude-code', subswitchVersion: version, families: [
      model('kimi', 'kimi-k2.6', 'kimi-fixture'),
      model('gemini', 'carbon', 'gemini-fixture'),
      model('grok', 'grok', 'grok-4.7', 'grok', 'grok', 'unknown'),
      model('grok', 'grok-4.7', 'grok-4.7', 'grok:grok-4.7', null, 'unknown'),
      model('grok', 'grok-4.6', 'grok-4.6', 'grok:grok-4.6', null, 'unknown'),
    ] });
    break;
  case 'models --json --schema-version 3 --client claude-code':
    reply({ kind: 'models', schemaVersion: 3, client: 'claude-code', models: { codex: [], claude: [] } });
    break;
  case 'doctor --json':
    reply({ schema: 1, version, providers: [['kimi', 'signed_in'], ['grok', 'not_checked']].map(([id, state]) => ({
      id, state, expiresAt: null, renewable: false, ...(id === 'grok' ? { program: 'found' } : {}),
    })) });
    break;
  default: {
    const [command, detach, flag, rawPort] = argv;
    const port = Number(rawPort);
    const configPath = resolve(home, '.devflow/proxy-routing.json');
    if (command !== 'serve' || detach !== '--detach' || flag !== '--port' || argv.length !== 4
      || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 4141
      || process.env.SUBSWITCH_CONFIG !== configPath || JSON.parse(readFileSync(configPath, 'utf8')).port !== port) {
      throw new Error('The picker fixture requires its own loopback port and config');
    }
    const server = createServer((req, res) => {
      if (req.url !== '/__subswitch/health') return res.writeHead(404).end();
      return res.setHeader('Content-Type', 'application/json').end(JSON.stringify({
        name: 'subswitch', version, pid: process.pid, nonce: 'abcdef0123456789abcdef0123456789',
      }));
    });
    // Keep the fixture in the test's process group, even for the detach form.
    server.listen(port, '127.0.0.1', () => process.stdout.write('ready\n'));
    break;
  }
}
