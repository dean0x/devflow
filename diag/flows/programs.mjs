// Where do programs put their temporary files when Claude Code starts them without Git Bash?
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { B, R } from './lib.mjs';
const dir = fileURLToPath(new URL('../programs', import.meta.url)).replaceAll('\\', '/');
const show = 6000;
const rows = (...names) => t => names.every(n => t.split('\n').some(l => l.startsWith(`ROW | ${n}`) && l.split(' | ')[3] === 'yes'));
const tool = (why, name, want) => ({ tool: name, why, input: {}, want, show });
const saved = (why, file, want) => B(why, v => `cat "${v.home}/${file}"`, want, { show });
export default {
  command: '/devflow:explore x',
  setup: `echo one > c.txt; git add .; git commit -qm first
    cat > "$HOME/add-hook.js" <<'JS'
const fs = require('fs'), home = process.argv[2], dir = process.argv[3], f = home + '/.claude/settings.json', s = JSON.parse(fs.readFileSync(f, 'utf8'));
const command = 'python "' + dir + '/tmp.py" save "' + home + '/hook-py.txt"; & "' + dir + '/tmp.ps1" -Save "' + home + '/hook-ps.txt"';
((s.hooks ??= {}).PreToolUse ??= []).push({ matcher: 'Read', hooks: [{ type: 'command', shell: 'powershell', command }] });
fs.writeFileSync(f, JSON.stringify(s, null, 2));
JS
    node "$HOME/add-hook.js" "$(cygpath -m "$HOME")" '${dir}'`,
  env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1', ENABLE_TOOL_SEARCH: 'false' },
  allow: 'PowerShell mcp__node__probe mcp__node__make mcp__py__probe',
  args: ({ root, home }) => {
    const file = path.join(root, 'mcp.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: {
      node: { command: process.execPath, args: [`${dir}/server.mjs`, path.join(home, 'start-node.txt')] },
      py: { command: 'python', args: [`${dir}/tmp.py`, 'serve', path.join(home, 'start-py.txt')] },
    } }));
    return ['--mcp-config', file];
  },
  main: [
    B('wait for the servers', 'sleep 20; echo end', /end/),
    saved('MCP server in node, at its start', 'start-node.txt', rows('node os.tmpdir()', 'python', 'powershell')),
    saved('MCP server in Python, at its start', 'start-py.txt', rows('tempfile.Named', 'tempfile.mkdtemp')),
    tool('MCP server in node, tool call', 'mcp__node__probe', rows('node os.tmpdir()', 'python', 'powershell')),
    tool('MCP server in Python, tool call', 'mcp__py__probe', rows('tempfile.Named', 'tempfile.mkdtemp')),
    { tool: 'PowerShell', why: 'PowerShell tool starts Python', input: { command: `python "${dir}/tmp.py"`, description: 'Python' }, want: rows('tempfile.Named'), show },
    { tool: 'PowerShell', why: 'PowerShell tool', input: { command: `& "${dir}/tmp.ps1"`, description: 'PowerShell' }, want: rows('New-TemporaryFile'), show },
    R('a call that starts the PowerShell hook', v => `${v.root}/c.txt`, /one/),
    { tool: 'PowerShell', why: 'PowerShell tool starts git', input: { command: `node "${dir}/measure.mjs" git`, description: 'git' }, want: rows('git diff of a .md', 'git diff of a .rtf', 'git diff, own', 'git commit that is signed'), show },
    B('Git Bash starts git', `node '${dir}/measure.mjs' git`, rows('git diff of a .md', 'git diff of a .rtf', 'git diff, own', 'git commit that is signed'), { show }),
    B('wait for the hook', 'sleep 3; echo end', /end/),
    saved('hook in PowerShell starts Python', 'hook-py.txt', rows('tempfile.Named')),
    saved('hook in PowerShell', 'hook-ps.txt', rows('New-TemporaryFile')),
    B('the same Python script from Git Bash', `python '${dir}/tmp.py'`, rows('tempfile.Named'), { show }),
    tool('a program makes the folder TMPDIR first', 'mcp__node__make', undefined),
  ],
};
