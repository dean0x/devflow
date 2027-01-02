// Where do programs put their temporary files when Claude Code starts them without Git Bash?
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { B, R } from './lib.mjs';
const dir = fileURLToPath(new URL('../programs', import.meta.url)).replaceAll('\\', '/');
const show = 6000;
const rows = (...names) => t => names.every(n => t.split('\n').some(l => l.startsWith(`ROW | ${n}`) && l.split(' | ')[3] === 'yes'));
// The line of init: git that Git Bash did not start stops with 128. The line of the user: it works.
const MODE = process.env.FLOW_MODE ?? 'init';
const special = ['git diff of a .rtf', 'git diff, own', 'git commit that is signed'];
const stops = t => special.every(n => t.split('\n').some(l => l.startsWith(`ROW | ${n}`) && l.includes('| exit 128 | NO |')));
const outside = t => rows('git diff of a .md', 'git commit')(t) && (MODE === 'absent' || (MODE === 'init' ? stops(t) : rows(...special)(t)));
const inBash = t => MODE === 'absent' || rows('git diff of a .md', ...special)(t);
// The two commands as a user types them, in a repository that the setup made.
const wantTyped = (name, good) => t => MODE === 'absent' || (good
  ? t.includes('commit=0') && /^gpgsig -----BEGIN/m.test(t) && t.includes(`subject=${name}`) && /^\+.*two/m.test(t) && t.includes('diff=0')
  : t.includes('commit=128') && !/^gpgsig/m.test(t) && !t.includes(`subject=${name}`) && t.includes('diff=128'));
const typed = (v, name, code) => `git -C "${v.home}/r" commit -q --allow-empty -S -m ${name}; echo "commit=${code}"; git -C "${v.home}/r" cat-file commit HEAD; git -C "${v.home}/r" log -1 --format=subject=%s; git -C "${v.home}/r" diff one two -- a.rtf; echo "diff=${code}"`;
const tool = (why, name, want) => ({ tool: name, why, input: {}, want, show });
const saved = (why, file, want) => B(why, v => `cat "${v.home}/${file}"`, want, { show });
export default {
  command: '/devflow:explore x',
  setup: `echo one > c.txt; git add .; git commit -qm first
    R="$(cygpath -m "$HOME")/r"; git init -q "$R"
    for n in one two; do printf '{rtf1 %s}\\n' "$n" > "$R/a.rtf"; git -C "$R" add .; git -C "$R" commit -qm "$n"; git -C "$R" tag "$n"; done
    cat > "$R/.git/signer.sh" <<'SIGNER'
#!/bin/sh
for last; do :; done
{ echo "-----BEGIN SSH SIGNATURE-----"; echo "made-up"; echo "-----END SSH SIGNATURE-----"; } > "$last.sig"
SIGNER
    echo made-up > "$R/.git/key.txt"
    git -C "$R" config gpg.format ssh; git -C "$R" config user.signingkey "$R/.git/key.txt"; git -C "$R" config gpg.ssh.program "$R/.git/signer.sh"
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
    tool('MCP server in node, tool call', 'mcp__node__probe', t => rows('node os.tmpdir()', 'python', 'powershell')(t) && outside(t)),
    tool('MCP server in Python, tool call', 'mcp__py__probe', rows('tempfile.Named', 'tempfile.mkdtemp')),
    { tool: 'PowerShell', why: 'PowerShell tool starts Python', input: { command: `python "${dir}/tmp.py"`, description: 'Python' }, want: rows('tempfile.Named'), show },
    { tool: 'PowerShell', why: 'PowerShell tool', input: { command: `& "${dir}/tmp.ps1"`, description: 'PowerShell' }, want: rows('New-TemporaryFile'), show },
    R('a call that starts the PowerShell hook', v => `${v.root}/c.txt`, /one/),
    { tool: 'PowerShell', why: 'PowerShell tool starts git', input: { command: `node "${dir}/measure.mjs" git`, description: 'git' }, want: outside, show },
    B('Git Bash starts git', `node '${dir}/measure.mjs' git`, inBash, { show }),
    { tool: 'PowerShell', why: 'typed in the PowerShell tool: signed commit and diff of a .rtf file', input: v => ({ command: typed(v, 'ps', '$LASTEXITCODE'), description: 'git' }), want: wantTyped('ps', MODE !== 'init'), show },
    B('typed in the Bash tool: signed commit and diff of a .rtf file', v => typed(v, 'bash', '$?'), wantTyped('bash', true), { show }),
    B('mktemp alone', 'mktemp; echo "exit=$?"', MODE === 'absent' ? /exit=1/ : /\/tmp\.\w+\nexit=0/, { show }),
    B('a plain commit', v => `git -C "${v.home}/r" commit -q --allow-empty -m plain; echo "exit=$?"`, /^exit=0$/m, { show }),
    B('wait for the hook', 'sleep 3; echo end', /end/),
    saved('hook in PowerShell starts Python', 'hook-py.txt', rows('tempfile.Named')),
    saved('hook in PowerShell', 'hook-ps.txt', rows('New-TemporaryFile')),
    B('the same Python script from Git Bash', `python '${dir}/tmp.py'`, rows('tempfile.Named'), { show }),
    tool('a program makes the folder TMPDIR first', 'mcp__node__make', undefined),
  ],
};
