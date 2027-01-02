import * as fs from 'node:fs';
import * as path from 'node:path';
import { run } from './lib.mjs';
export async function project(home, env, dir = 'proj') {
  const proj = path.join(home, dir); fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'a.ts'), 'export const a = 1;\n'); fs.writeFileSync(path.join(proj, 'main.py'), 'print(1)\n');
  fs.writeFileSync(path.join(proj, 'package.json'), '{"name":"demo","dependencies":{"react":"19.0.0"}}\n'); fs.writeFileSync(path.join(proj, 'tsconfig.json'), '{}\n');
  const git = (...a) => run('git', ['-c', 'user.name=A', '-c', 'user.email=a@example.com', ...a], { cwd: proj, env });
  await git('init', '-q', '-b', 'main'); await git('add', '.'); await git('commit', '-qm', 'one'); await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return proj;
}

