// Cases on places: mapped and subst drives, long names, names of the home folder, line endings.
import fs from 'node:fs';
import path from 'node:path';
import { BASH, all, ask, count, devflow, gitRepo, hook, linesOf, note, run, say, settingsOf, show, userEnv } from './lib.mjs';

const W = 'C:\\w3\\places';
const product = path.resolve(path.dirname(process.env.W3_CLI ?? 'dist/cli.js'), '..');
const first = s => s.replaceAll('\r', '').trim();
const script = (home, name, args, o) => run(process.execPath, [`${home}\\.devflow\\scripts\\${name}`, ...args], o);

await all({
  async 'B-P3'() {
    const home = `${W}\\drives`, env = userEnv(home);
    fs.mkdirSync('D:\\share', { recursive: true }); fs.mkdirSync('D:\\real', { recursive: true });
    const s1 = run('net', ['share', 'dfs=D:\\share', '/grant:everyone,full'], { env });
    const s2 = run('net', ['use', 'Z:', '\\\\localhost\\dfs'], { env });
    const s3 = run('subst', ['Y:', 'D:\\real'], { env });
    note('B-P3', `share ${s1.code}, net use ${s2.code}, subst ${s3.code}`);
    gitRepo('D:\\plain', env);
    devflow(['init', '--recommended', '--curation'], { cwd: 'D:\\plain', env });
    const got = {};
    for (const [name, repo, trust] of [['control', 'D:\\plain', false], ['mapped', 'Z:\\repo', false], ['mapped-trusted', 'Z:\\repo', true], ['subst', 'Y:\\repo', false]]) {
      if (trust) run('git', ['config', '--global', '--add', 'safe.directory', '*'], { cwd: home, env });
      gitRepo(repo, env);
      const top = run('git', ['rev-parse', '--show-toplevel'], { cwd: repo, env });
      const root = script(home, 'resolve-root.cjs', [], { cwd: repo, env });
      const claim = script(home, 'plan-files.cjs', ['claim', 'reviews', 'main'], { cwd: repo, env });
      const same = run(BASH, ['-c', 'W="$(pwd -W)"; test "$(git -C "$W" rev-parse --show-toplevel)" = "$W"; echo "$W $?"'], { cwd: repo, env });
      note('B-P3', `${name}: the folder test of implement with the start folder: ${same.all}`);
      const line = linesOf(settingsOf(home)).find(([, l]) => l.includes('capture-prompt'))[1];
      const h = hook(line, 'UserPromptSubmit', repo, env);
      const row = fs.existsSync(path.join(repo, '.devflow', 'curation', '.pending-turns.jsonl'));
      const inGit = run(BASH, ['-c', 'pwd; git rev-parse --show-toplevel'], { cwd: repo, env });
      got[name] = { top: first(top.all), root: root.code, claim: claim.code };
      note('B-P3', `${name}: toplevel exit ${top.code} ${first(top.all).slice(0, 160)}; resolve-root exit ${root.code} ${root.all.slice(0, 200)}; plan-files claim exit ${claim.code} ${claim.all.slice(0, 200)}; capture-prompt exit ${h.code}, row ${row}; in Git Bash: ${inGit.all.slice(0, 160)}`);
    }
    const ok = got.control.root === 0 && got.control.claim === 0;
    for (const n of ['mapped', 'mapped-trusted', 'subst']) say(`B-P3-${n}`, !ok ? 'unclear' : got[n].root !== 0 || got[n].claim !== 0 ? 'true' : 'false', `git gives ${got[n].top.slice(0, 120)}; resolve-root ${got[n].root}, claim ${got[n].claim}; control 0 and 0`);
  },
  async 'B-P8'() {
    const home = `${W}\\long-home`, env = userEnv(home), repo = `${W}\\${'f'.repeat(80)}`, branch = 'b'.repeat(190);
    gitRepo(repo, env);
    devflow(['init', '--recommended'], { cwd: repo, env });
    const co = run('git', ['checkout', '-q', '-b', branch], { cwd: repo, env });
    const claim = script(home, 'plan-files.cjs', ['claim', 'reviews', branch], { cwd: repo, env });
    const dir = /RUN_DIR=(.*)/.exec(claim.out)?.[1]?.trim();
    if (!dir) { say('B-P8', 'false', `checkout ${co.code} ${co.all.slice(0, 150)}; claim exit ${claim.code} ${claim.all.slice(0, 300)}`); return; }
    fs.writeFileSync(`${dir}/n.md`, 'from node\n');
    const gb = run(BASH, ['-c', `printf 'from bash\\n' > '${dir}/b.md' && cat '${dir}/n.md'`], { cwd: repo, env });
    const r = await ask({ cwd: repo, env, args: ['--allowedTools', 'Bash Read Write'], calls: [['Write', { file_path: `${dir}/w.md`, content: 'from write\n' }], ['Read', { file_path: `${dir}/n.md` }], ['Bash', { command: `cat '${dir}/w.md' '${dir}/b.md'`, description: 'x' }]] });
    const st = run('git', ['status', '--short'], { cwd: repo, env });
    const fine = gb.code === 0 && !r.results[0].err && /from node/.test(r.results[1].text) && /from write[\s\S]*from bash/.test(r.results[2].text);
    say('B-P8', fine ? 'true' : 'false', `all right with a path of ${dir.length + 5} characters; claim ${claim.code}; Git Bash ${gb.code}; Write: ${r.results[0].text.slice(-80)}; Read: ${r.results[1].text.slice(0, 60)}; Bash: ${r.results[2].text.slice(0, 80)}; git status exit ${st.code} ${st.errText.slice(0, 120)}`);
  },
  async 'B-P9'() {
    const cli = [];
    for (const name of ['plain', 'Иван', '李雷', "O'Brien", 'A&B', '100%', 'Hi!', 'x (y)', 'First Last']) {
      const home = `C:\\w3\\names\\${name}`, env = userEnv(home), repo = `${home}\\repo`;
      gitRepo(repo, env);
      const a = devflow(['init', '--recommended', '--curation'], { cwd: repo, env });
      const text = a.code === 0 ? fs.readFileSync(`${home}\\.claude\\settings.json`, 'utf8') : '';
      const lines = a.code === 0 ? linesOf(JSON.parse(text)) : [];
      const res = lines.map(([ev, l]) => [ev, hook(l, ev, repo, env)]);
      const bad = res.filter(([, r]) => r.code !== 0);
      const row = fs.existsSync(`${repo}\\.devflow\\curation\\.pending-turns.jsonl`);
      const start = res.filter(([ev]) => ev === 'SessionStart').map(([, r]) => r.out).join(' ');
      const hud = res.find(([ev]) => ev === 'StatusLine')?.[1].out ?? '';
      const claim = script(home, 'plan-files.cjs', ['claim', 'reviews', 'main'], { cwd: repo, env });
      const root = script(home, 'resolve-root.cjs', [], { cwd: repo, env });
      const inBash = run(BASH, ['-c', 'node "$HOME/.devflow/scripts/resolve-root.cjs"; echo "rc=$?"'], { cwd: repo, env });
      say(`B-P9-script-${name}`, /rc=0/.test(inBash.out) ? 'true' : 'false', `a prompt line in Git Bash, node "$HOME/.devflow/scripts/resolve-root.cjs": ${/rc=\d+/.exec(inBash.out)?.[0]} ${/Error:[^\n]*/.exec(inBash.all)?.[0] ?? ''}`);
      if (name === "O'Brien" || name === 'plain') {
        const r = await ask({ cwd: repo, env, args: ['--allowedTools', 'Bash'], calls: [['Bash', { command: 'node "$HOME/.devflow/scripts/resolve-root.cjs"; echo "rc=$?"', description: 'x' }]] });
        say(`B-P9-tool-${name}`, /rc=0/.test(r.results[0].text) ? 'true' : 'false', `the same line in the Bash tool of Claude Code: ${/Error:[^\n]*/.exec(r.results[0].text)?.[0] ?? ''} ${/rc=\d+/.exec(r.results[0].text)?.[0]}`);
      }
      const u = devflow(['uninstall', '--yes'], { cwd: repo, env });
      const good = a.code === 0 && bad.length === 0 && text.includes(name) && u.code === 0;
      cli.push(good);
      say(`B-P9-${name}`, good ? 'true' : 'false', `init ${a.code}; letters in settings.json: ${text.includes(name)}; hooks not 0: ${bad.map(([e, r]) => `${e} ${r.code} ${r.errText.slice(0, 80)}`).join(', ') || 'none'} of ${lines.length}; status line ${hud.length} characters; row ${row}; session start: ${/[^"]{0,60}(paused|pause)[^"]{0,120}/i.exec(start)?.[0] ?? 'no pause'}; resolve-root ${root.code}; claim ${claim.code} ${claim.errText.slice(0, 140)}; uninstall ${u.code}`);
      if (a.code !== 0) show('B-P9', name, a.all.slice(-800));
    }
  },
  async 'B-P10'() {
    const home = `${W}\\crlf-home`, env = userEnv(home), src = `${W}\\crlf-src`;
    gitRepo(src, env);
    const g = (cwd, ...a) => run('git', a, { cwd, env });
    g(src, 'config', '--global', 'core.autocrlf', 'false');
    devflow(['init', '--recommended', '--curation'], { cwd: src, env });
    const ss = linesOf(settingsOf(home)).filter(([e]) => e === 'SessionStart');
    for (const [e, l] of ss) hook(l, e, src, env);
    fs.mkdirSync(`${src}\\.devflow\\features\\alpha`, { recursive: true }); fs.mkdirSync(`${src}\\scripts`, { recursive: true });
    fs.writeFileSync(`${src}\\.devflow\\project.json`, '{\n  "compliance": "none"\n}\n');
    fs.writeFileSync(`${src}\\.devflow\\conventions.md`, '# Conventions\n\n- one\n');
    fs.writeFileSync(`${src}\\.devflow\\features\\index.md`, '# Index\n\n- [alpha](alpha/KNOWLEDGE.md): one\n');
    fs.writeFileSync(`${src}\\.devflow\\features\\alpha\\KNOWLEDGE.md`, '---\ntitle: alpha\n---\n\n# Alpha\n');
    for (const f of ['lint-pack.sh']) fs.writeFileSync(`${src}\\scripts\\${f}`, fs.readFileSync(`${product}\\templates\\lint-pack\\${f}`, 'utf8').replaceAll('\r', ''));
    fs.writeFileSync(`${src}\\.lint-pack.conf`, fs.readFileSync(`${product}\\templates\\lint-pack\\.lint-pack.conf`, 'utf8').replaceAll('\r', '').replace('ids.enabled=false', 'ids.enabled=true'));
    g(src, 'add', '-f', '.gitignore', '.devflow/project.json', '.devflow/conventions.md', '.devflow/features', 'scripts', '.lint-pack.conf'); g(src, 'commit', '-q', '-m', 'b');
    for (const crlf of ['false', 'true']) {
      const c = `${W}\\crlf-clone-${crlf}`;
      g(W, 'config', '--global', 'core.autocrlf', crlf); g(W, 'clone', '-q', src, c);
      const cr = f => count(fs.readFileSync(path.join(c, f), 'latin1'), /\r/g);
      const before = `gitignore ${cr('.gitignore')}, project.json ${cr('.devflow/project.json')}, index.md ${cr('.devflow/features/index.md')}, lint-pack.sh ${cr('scripts/lint-pack.sh')}`;
      const set = script(home, 'resolve-settings.cjs', [], { cwd: c, env });
      const tr = devflow(['tracker', '--status'], { cwd: c, env });
      const hooks = [0, 1].flatMap(() => ss.map(([e, l]) => hook(l, e, c, env).code));
      const d = g(c, 'diff', '--stat'), st = g(c, 'status', '--short');
      fs.appendFileSync(path.join(c, 'a.txt'), 'b TP-12\n'); g(c, 'commit', '-q', '-am', 'c');
      const base = g(c, 'rev-parse', 'HEAD~1').out.trim();
      const lp = run(BASH, ['scripts/lint-pack.sh', base], { cwd: c, env });
      say(`B-P10-autocrlf-${crlf}`, d.out === '' ? 'true' : 'false', `no change of a tracked file: ${d.out === ''} ${d.out.slice(0, 120)}; status: ${st.out.slice(0, 120) || 'clean'}; CR counts: ${before}; resolve-settings ${set.code} ${set.out.slice(0, 120)}; tracker --status ${tr.code}; session start ${hooks.join(' ')}`);
      say(`B19-autocrlf-${crlf}`, crlf === 'true' ? (lp.code !== 0 && /\r|error|not found/i.test(lp.all) ? 'true' : 'false') : 'info', `lint pack in Git Bash: exit ${lp.code} ${lp.all.slice(-260)}`);
    }
  },
  async 'A-P8'() {
    const script6 = process.env.W3_KNOWLEDGE;
    const home = `${W}\\kb-home`, env = userEnv(home);
    for (const crlf of ['false', 'true']) {
      const repo = `${W}\\kb-${crlf}`; gitRepo(repo, env);
      const g = (...a) => run('git', a, { cwd: repo, env });
      g('config', 'core.autocrlf', crlf);
      fs.mkdirSync(`${repo}\\.devflow\\features\\alpha`, { recursive: true });
      const ix = `${repo}\\.devflow\\features\\index.md`, kb = `${repo}\\.devflow\\features\\alpha\\KNOWLEDGE.md`;
      fs.writeFileSync(ix, '# Index\n\n- [alpha](alpha/KNOWLEDGE.md): one\n'); fs.writeFileSync(kb, '---\ntitle: alpha\n---\n\n# Alpha\n');
      g('add', '-f', '.devflow/features'); g('commit', '-q', '-m', 'kb');
      fs.rmSync(ix); fs.rmSync(kb); g('checkout', '--', '.');
      const n = count(fs.readFileSync(kb, 'latin1'), /\r/g), m = count(fs.readFileSync(ix, 'latin1'), /\r/g);
      say(`A-P8-autocrlf-${crlf}`, crlf === 'true' ? (n > 0 ? 'true' : 'false') : 'info', `after the checkout: CR in KNOWLEDGE.md ${n}, in index.md ${m}`);
      if (!script6) continue;
      const k = run(process.execPath, [script6, 'check', 'alpha'], { cwd: repo, env });
      // A copy that goes past the two missing constants, to see the next answer. Only for this measuring.
      const copy = path.join(path.dirname(script6), 'knowledge-w3.cjs');
      fs.writeFileSync(copy, fs.readFileSync(script6, 'utf8').replace('!fs.constants.O_NOFOLLOW || !fs.constants.O_NONBLOCK || ', '').replace('return root === cwd ? { ok: true, root, repo: true }', 'return path.resolve(root) === cwd ? { ok: true, root: cwd, repo: true }'));
      const k2 = run(process.execPath, [copy, 'check', 'alpha'], { cwd: repo, env });
      fs.rmSync(copy);
      say(`C-P7-autocrlf-${crlf}`, crlf === 'true' ? (/unsupported git transform/.test(k2.all) ? 'true' : 'unclear') : 'info', `1006 as it is: exit ${k.code} ${k.all.slice(0, 200)}; past the constants and the compare of C:/ with C:\\: exit ${k2.code} ${k2.all.slice(0, 250)}`);
    }
  },
});
