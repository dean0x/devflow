const fs = require('node:fs');

const scenario = JSON.parse(fs.readFileSync(process.env.SUBSWITCH_CONFIG, 'utf8'));
const response = JSON.stringify({ schema: 1, version: '0.13.0', checkedAt: '2026-12-05T10:00:00.000Z', providers: [] });

switch (scenario.mode) {
  case 'inspect':
    process.stderr.write(JSON.stringify({
      argv: process.argv.slice(2), cwd: process.cwd(),
      envHash: require('node:crypto').createHash('sha256').update(JSON.stringify(
        Object.entries(process.env).filter(([key]) => key !== '__CF_USER_TEXT_ENCODING').sort(),
      )).digest('hex'),
    }));
    process.stdout.write(response);
    break;
  case 'refresh-reject':
    if (scenario.providers?.kimi !== undefined) process.stdout.write('invalid candidate');
    else process.stdout.write(JSON.stringify({ schema: 1, version: '0.13.0', providers: [
      { id: 'kimi', state: 'signed_in', expiresAt: null, renewable: false },
    ] }));
    break;
  case 'overflow':
    process.stderr.write(`first\u001b[31m${'x'.repeat(4096)}last`);
    process.stdout.write('x'.repeat(256 * 1024));
    break;
  case 'wait': {
    const ready = fs.createReadStream(scenario.release, { flags: 'r' });
    ready.once('data', () => ready.destroy());
    break;
  }
  default:
    process.stdout.write(response);
}
