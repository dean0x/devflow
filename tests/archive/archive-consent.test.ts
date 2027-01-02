import fs, { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadArchiveConsent } from '../../src/core/archive-consent.js';
import type { ArchiveConsentModule } from '../../src/core/archive-consent.js';
import { fillArchiveConsent } from './full-consent.js';

const modulePath = fileURLToPath(new URL('../../src/assets/scripts/lib/archive-consent.cjs', import.meta.url));
function consent(): ArchiveConsentModule {
  const loaded = loadArchiveConsent();
  if (!loaded.ok) throw new Error(`Cannot load archive consent: ${loaded.error.kind}`);
  return loaded.value;
}
const a = '/project/a/.git';
const b = '/project/b/.git';
const c = '/project/c/.git';
const version = '0.2.0';
const at = '2026-12-22T01:02:03.000Z';
const id = 'consent-id-first';
const next = { now: () => new Date('2026-12-23T01:02:03.000Z'), randomId: () => 'consent-id-later' };
const deps = { now: () => new Date(at), randomId: () => id };
const entry = { state: 'on', at, id } as const;
const model = { v: 1, all: true, bundle: version, projects: { [a]: entry } } as const;

let root: string;
let dir: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'archive-consent-'));
  dir = join(root, 'archive');
  file = join(dir, 'consent.json');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(bytes: string | Buffer, mode = 0o600) {
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(file, bytes, { mode });
}

function saved() {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function expectSavedConsentKeys() {
  expect(Object.keys(saved()).sort()).toEqual(['all', 'bundle', 'projects', 'v']);
}

function writer(op: 'projectYes' | 'automaticYes', project: string, barrier: string) {
  const fixture = fileURLToPath(new URL('./consent-writer.cjs', import.meta.url));
  const child = spawn(process.execPath, [fixture, modulePath, op, root, project, version, barrier], {
    timeout: 60_000, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe'],
  });
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  return { child, done };
}

function ready(child: ReturnType<typeof writer>['child']) {
  return new Promise<string>((resolve, reject) => {
    child.stdout.once('data', (bytes: Buffer) => resolve(bytes.toString()));
    child.once('close', code => reject(new Error(`Writer closed before it was ready: ${code}`)));
  });
}

describe.skipIf(process.platform === 'win32')('archive consent', () => {
  it('distinguishes absent and valid files, and accepts future times as file data', () => {
    expect(consent().readConsent(root)).toEqual({ ok: true, value: { kind: 'missing' } });
    const future = { ...model, projects: { [a]: { ...entry, at: '9999-01-01T00:00:00.000Z' } } };
    put(JSON.stringify(future));
    expect(consent().readConsent(root)).toEqual({ ok: true, value: { kind: 'valid', consent: future } });
    expect(consent().projectHasConsent(future, a, deps.now())).toBe(false);
  });

  it.each([
    ['bad JSON', '{'],
    ['invalid UTF-8', Buffer.from([0xff])],
    ['over limit', JSON.stringify(model).padEnd(256 * 1024 + 1)],
    ['wrong schema version', JSON.stringify({ ...model, v: 2 })],
    ['wrong all type', JSON.stringify({ ...model, all: 'true' })],
    ['unexpected key', JSON.stringify({ ...model, extra: 1 })],
    ['empty bundle', JSON.stringify({ ...model, bundle: '' })],
    ['bundle control', JSON.stringify({ ...model, bundle: String.fromCharCode(133) })],
    ['projects array', JSON.stringify({ ...model, projects: [] })],
    ['duplicate top-level key', `{"\\u0076":1,${JSON.stringify(model).slice(1)}`],
    ['duplicate project key', JSON.stringify(model).replace('"projects":{', `"projects":{${JSON.stringify(b)}:${JSON.stringify(entry)},${JSON.stringify(b)}:${JSON.stringify(entry)},`)],
    ['duplicate entry key', JSON.stringify(model).replace('"state":"on"', '"state":"off","st\\u0061te":"on"')],
    ['relative project', JSON.stringify({ ...model, projects: { 'project/.git': entry } })],
    ['unnormalized project', JSON.stringify({ ...model, projects: { '/project/../a/.git': entry } })],
    ['project control', JSON.stringify({ ...model, projects: { ['/project/' + String.fromCharCode(127)]: entry } })],
    ['unexpected entry key', JSON.stringify({ ...model, projects: { [a]: { ...entry, extra: 1 } } })],
    ['bad state', JSON.stringify({ ...model, projects: { [a]: entry, [b]: { ...entry, state: 'yes' } } })],
    ['bad id', JSON.stringify({ ...model, projects: { [a]: { ...entry, id: `${id}\n` } } })],
    ['invalid UTC time', JSON.stringify({ ...model, projects: { [a]: { ...entry, at: '2026-02-30T01:02:03.000Z' } } })],
  ])('refuses the whole file for %s', (_label, bytes) => {
    put(bytes);
    expect(consent().readConsent(root)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
  });

  it('refuses non-private files, links, and a linked archive directory', () => {
    put(JSON.stringify(model));
    chmodSync(file, 0o640);
    expect(consent().readConsent(root).ok).toBe(false);
    chmodSync(file, 0o600);
    linkSync(file, join(root, 'hard-link'));
    expect(consent().readConsent(root).ok).toBe(false);
    rmSync(file);
    symlinkSync(join(root, 'hard-link'), file);
    expect(consent().readConsent(root).ok).toBe(false);
    rmSync(dir, { recursive: true });
    const foreign = mkdirSync(join(root, 'foreign'), { mode: 0o700, recursive: true });
    symlinkSync(foreign!, dir);
    expect(consent().readConsent(root).ok).toBe(false);
    expect(consent().machineYes(root, version, deps).ok).toBe(false);
  });

  it.each(['folder', 'file'])('refuses an archive %s of another owner', part => {
    put(JSON.stringify(model));
    const foreign = part === 'folder' ? dir : file;
    const lstat = fs.lstatSync;
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike, options?: fs.StatSyncOptions) => {
      const stat = lstat(path, options);
      return path === foreign && stat ? Object.assign(stat, { uid: Number(stat.uid) + 1 }) : stat;
    }) as typeof fs.lstatSync);
    try {
      expect(consent().readConsent(root)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
      expect(consent().automaticYes(root, b, deps)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
    } finally {
      spy.mockRestore();
    }
    expect(saved()).toEqual(model);
    expect(consent().readConsent(root)).toMatchObject({ ok: true });
  });

  it.each(['on', 'off', 'no'] as const)('keeps a stored %s when an automatic yes comes', state => {
    const prior = { ...model, projects: { [a]: { ...entry, state } } };
    put(JSON.stringify(prior));
    expect(consent().automaticYes(root, a, next)).toEqual({ ok: true, value: { changed: false, resetInvalid: false } });
    expect(saved()).toEqual(prior);
  });

  it('writes one private project yes while the machine is off', () => {
    expect(consent().projectYes(root, a, version, deps)).toEqual({ ok: true, value: { changed: true, resetInvalid: false } });
    expect(saved()).toEqual({ ...model, all: false });
    expect(lstatSync(dir).mode & 0o7777).toBe(0o700);
    expect(lstatSync(file).mode & 0o7777).toBe(0o600);
    expect(consent().automaticYes(root, b, next)).toEqual({ ok: true, value: { changed: false, resetInvalid: false } });
    expect(consent().listProjects(root)).toEqual({ ok: true, value: [[a, entry]] });
  });

  it('rotates off entries after machine yes and retains no entries', () => {
    expect(consent().machineYes(root, version, deps)).toMatchObject({ ok: true, value: { changed: true } });
    expectSavedConsentKeys();
    expect(consent().automaticYes(root, a, deps)).toMatchObject({ ok: true, value: { changed: true } });
    expectSavedConsentKeys();
    expect(consent().automaticYes(root, b, deps)).toMatchObject({ ok: true, value: { changed: true } });
    expectSavedConsentKeys();
    expect(consent().projectOff(root, b, next)).toMatchObject({ ok: true, value: { changed: true } });
    expectSavedConsentKeys();
    consent().projectForbidden(root, c, version, deps);
    consent().projectYes(root, a, version, next);
    expect(saved().projects[a]).toEqual(entry);
    expect(consent().machineOff(root).ok).toBe(true);
    expect(saved().projects[a]).toEqual({ ...entry, state: 'off' });
    expect(consent().machineYes(root, version, next).ok).toBe(true);
    expectSavedConsentKeys();
    expect(saved().projects).toEqual({
      [a]: { state: 'on', at: next.now().toISOString(), id: next.randomId() },
      [b]: { ...entry, state: 'no' }, [c]: { ...entry, state: 'no' },
    });
  });

  it('rechecks that consent is missing before a Recommended write', () => {
    const api = consent();
    expect(api.machineYes(root, version).ok).toBe(true);
    expect(api.machineOff(root, true).ok).toBe(true);
    const before = readFileSync(file, 'utf8');
    expect(api.recommendedYes(root, version, { kind: 'missing' })).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('accepts Recommended with no file but not with invalid data', () => {
    const api = consent();
    put('{}');
    expect(api.recommendedYes(root, version, { kind: 'missing' })).toEqual({ ok: false, error: 'INVALID_CONSENT' });
    expect(readFileSync(file, 'utf8')).toBe('{}');
    expect(api.machineYes(root, version).ok).toBe(true);
    expect(api.readConsent(root)).toMatchObject({ value: { consent: { all: true } } });
  });

  it('rejects Recommended over a project entry even when the file is unchanged', () => {
    const api = consent();
    expect(api.projectYes(root, a, version, deps).ok).toBe(true);
    const prior = api.readConsentSnapshot(root);
    if (!prior.ok) throw new Error('Could not read project consent');
    expect(api.recommendedYes(root, version, prior.value)).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(api.readConsentSnapshot(root)).toEqual(prior);
  });

  it('rejects a repeat off after the reset preview even when the consent bytes are the same', () => {
    const api = consent();
    expect(api.machineYes(root, version).ok).toBe(true);
    expect(api.machineOff(root, true).ok).toBe(true);
    const prior = api.readConsentSnapshot(root);
    const before = readFileSync(file, 'utf8');
    if (!prior.ok) throw new Error('Could not read saved consent');
    expect(api.machineOff(root, true).ok).toBe(true);
    expect(api.recommendedYes(root, version, prior.value)).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('accepts a missing file or an unchanged reset choice without project entries', () => {
    const api = consent();
    expect(api.recommendedYes(root, version, { kind: 'missing' }).ok).toBe(true);
    expectSavedConsentKeys();
    expect(api.machineOff(root).ok).toBe(true);
    const prior = api.readConsentSnapshot(root);
    if (!prior.ok) throw new Error('Could not read saved consent');
    expect(api.recommendedYes(root, version, prior.value).ok).toBe(true);
    expectSavedConsentKeys();
    expect(api.readConsent(root)).toMatchObject({ value: { consent: { all: true } } });
  });

  it.each(['project', 'automatic', 'machine'] as const)('checks the %s grant under the lock before it saves a yes', kind => {
    put(JSON.stringify({ ...model, projects: { [b]: { ...entry, state: 'off' } } }));
    const api = consent();
    let checked = false;
    const check = () => {
      checked = fs.existsSync(join(dir, 'consent.lock'));
      return false;
    };

    const grant = {
      project: () => api.projectYes(root, a, version, { check }),
      automatic: () => api.automaticYes(root, a, { check }),
      machine: () => api.machineYes(root, version, { projectGrant: { key: b, check } }),
    };
    const result = grant[kind]();
    expect(result).toMatchObject(kind === 'machine' ? { ok: true, value: { changed: false } } : { ok: false, error: 'GRANT_BLOCKED' });

    expect(checked).toBe(true);
    expect(saved().projects).toEqual({ [b]: { ...entry, state: 'off' } });
  });

  it('takes back only the project yes from the same attempt', () => {
    const api = consent();
    const first = api.projectYes(root, a, version, { ...deps, check: () => true });
    expect(first).toMatchObject({ ok: true, value: { grantId: id } });
    expect(api.projectOff(root, a, { expectedGrantId: id }).ok).toBe(true);
    expect(saved().projects[a].state).toBe('no');
    expect(api.projectYes(root, a, version, next).ok).toBe(true);

    expect(api.projectOff(root, a, { expectedGrantId: id }).ok).toBe(true);

    expect(saved().projects[a]).toEqual({ state: 'on', id: next.randomId(), at: next.now().toISOString() });
  });

  it('reports a reset only for explicit yes and does not change projects on a version update', () => {
    put('{');
    expect(consent().automaticYes(root, b, deps).ok).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('{');
    expect(consent().projectYes(root, a, version, deps)).toEqual({ ok: true, value: { changed: true, resetInvalid: true } });
    expect(consent().setBundleVersion(root, '0.2.5', version).ok).toBe(true);
    expect(consent().setBundleVersion(root, '0.4.0', version)).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(saved()).toEqual({ ...model, all: false, bundle: '0.2.5' });
  });

  it.each(['0.2.5', '0.3.0'])('refuses a project yes with incompatible terms from %s', candidate => {
    const before = JSON.stringify({ ...model, bundle: '0.4.0' });
    put(before);
    expect(consent().projectYes(root, b, candidate, deps)).toEqual({ ok: false, error: 'TERMS_CHANGED' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it.each((['machineYes', 'recommendedYes', 'setBundleVersion'] as const).flatMap(
    operation => ['0.2.5', '0.3.0'].map(candidate => ({ operation, candidate })),
  ))('refuses $operation with incompatible terms from $candidate', ({ operation, candidate }) => {
    const api = consent();
    const before = JSON.stringify({ ...model, bundle: '0.4.0', projects: {} });
    put(before);
    const prior = api.readConsentSnapshot(root);
    if (!prior.ok) throw new Error('Cannot read the consent fixture');
    const changes = {
      machineYes: () => api.machineYes(root, candidate, deps),
      recommendedYes: () => api.recommendedYes(root, candidate, prior.value),
      setBundleVersion: () => api.setBundleVersion(root, candidate),
    };
    expect(changes[operation]()).toEqual({ ok: false, error: 'TERMS_CHANGED' });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('keeps the saved bundle and other entries when a project turns off or a project policy refuses', () => {
    const api = consent();
    const prior = { ...model, bundle: '0.4.0', projects: { [a]: entry, [b]: entry } };
    put(JSON.stringify(prior));
    expect(api.projectOff(root, a, next).ok).toBe(true);
    expectSavedConsentKeys();
    expect(api.projectForbidden(root, b, version, next).ok).toBe(true);
    expect(saved()).toEqual({ ...prior, projects: { [a]: { ...entry, state: 'no' }, [b]: { ...entry, state: 'no' } } });
  });

  it('leaves invalid bytes after a policy refusal and an automatic yes', () => {
    put('{');
    const api = consent();
    expect(api.projectForbidden(root, a, version, deps)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
    expect(api.automaticYes(root, b, deps)).toEqual({ ok: false, error: 'INVALID_CONSENT' });
    expect(readFileSync(file, 'utf8')).toBe('{');
  });

  it('refuses a pending project yes after another process saves higher terms', { timeout: 60_000 }, async () => {
    const api = consent();
    expect(api.machineYes(root, version, deps).ok).toBe(true);
    const lock = join(dir, 'consent.lock');
    const barrier = join(root, 'continue');
    mkdirSync(lock);
    const pending = writer('projectYes', b, barrier);
    let exit: number | null;
    let before: Buffer | undefined;
    try {
      expect(await ready(pending.child)).toBe('waiting\n');
      rmdirSync(lock);
      expect(api.setBundleVersion(root, '0.4.0').ok).toBe(true);
      before = readFileSync(file);
    } finally {
      writeFileSync(barrier, '');
      exit = await pending.done;
    }
    expect(exit).toBe(1);
    expect(before !== undefined && readFileSync(file).equals(before)).toBe(true);
  });

  it('records a new project refusal and a machine off after the writer refuses another yes', () => {
    const api = consent();
    expect(api.machineYes(root, version).ok).toBe(true);
    const denied = fillArchiveConsent(api, root, root);

    expect(api.projectOff(root, denied).ok).toBe(true);
    expect(api.machineOff(root).ok).toBe(true);
    const stopped = api.readConsent(root);
    if (!stopped.ok || stopped.value.kind !== 'valid') throw new Error('Consent is not readable.');
    expect(stopped.value.consent.all).toBe(false);
    expect(stopped.value.consent.projects[denied]?.state).toBe('no');
    expect(Object.values(stopped.value.consent.projects).some(value => value.state === 'on')).toBe(false);
  });

  it('uses the reserved space for a bundle version change, not for an explicit yes', () => {
    const api = consent();
    const project = `/${'x'.repeat(241 * 1024)}/.git`;
    put(JSON.stringify({ ...model, projects: { [project]: entry } }));
    expect(api.readConsent(root).ok).toBe(true);
    expect(api.machineYes(root, '0.2.5')).toEqual({ ok: false, error: 'INVALID_CHANGE' });
    expect(api.setBundleVersion(root, '0.2.5').ok).toBe(true);
    expect(saved().bundle).toBe('0.2.5');
  });

  it('keeps the prior consent and releases the lock after a full disk error', () => {
    put(JSON.stringify(model));
    const api = consent();
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('No space left'), { code: 'ENOSPC' });
    });
    try {
      expect(api.machineOff(root)).toEqual({ ok: false, error: 'WRITE_FAILED' });
    } finally {
      write.mockRestore();
    }
    expect(saved()).toEqual(model);
    expect(fs.readdirSync(dir)).toEqual(['consent.json']);
    expect(api.machineOff(root).ok).toBe(true);
  });

  it('leaves a replacement lock and the prior consent intact', () => {
    put(JSON.stringify(model));
    const lock = join(dir, 'consent.lock');
    const change = consent().automaticYes(root, b, { randomId() {
      rmdirSync(lock);
      mkdirSync(lock);
      return id;
    } });
    expect(change).toEqual({ ok: false, error: 'LOCK_BUSY' });
    expect(saved()).toEqual(model);
    expect(lstatSync(lock).isDirectory()).toBe(true);
  });

  it('does not restore consent after its removal during a project change', () => {
    put(JSON.stringify(model));
    const change = consent().automaticYes(root, b, { randomId() {
      rmSync(file);
      return id;
    } });
    expect(change).toEqual({ ok: false, error: 'CONSENT_CHANGED' });
    expect(consent().readConsent(root)).toEqual({ ok: true, value: { kind: 'missing' } });
  });

  it('refuses consent changes through a linked machine folder', () => {
    put(JSON.stringify(model));
    const linked = join(root, 'link');
    symlinkSync(root, linked);
    expect(consent().readConsent(linked).ok).toBe(false);
    expect(consent().projectOff(linked, a).ok).toBe(false);
    expect(saved()).toEqual(model);
  });

  it('keeps both entries when two processes contend for the same lock', { timeout: 60_000 }, async () => {
    consent().machineYes(root, version, deps);
    const lock = join(dir, 'consent.lock');
    const barrier = join(root, 'continue');
    mkdirSync(lock);
    const first = writer('projectYes', a, barrier);
    const second = writer('projectYes', b, barrier);
    let exits: (number | null)[];
    try {
      expect(await Promise.all([ready(first.child), ready(second.child)])).toEqual(['waiting\n', 'waiting\n']);
    } finally {
      rmdirSync(lock);
      writeFileSync(barrier, '');
      exits = await Promise.all([first.done, second.done]);
    }
    expect(exits).toEqual([0, 0]);
    expect(Object.keys(saved().projects).sort()).toEqual([a, b]);
  });

  it('does not add an automatic yes after a machine off wins the lock', { timeout: 60_000 }, async () => {
    consent().machineYes(root, version, deps);
    consent().projectOff(root, a, deps);
    expect(consent().automaticYes(root, a, next).ok).toBe(true);
    expect(saved().projects[a]).toEqual({ ...entry, state: 'no' });
    const lock = join(dir, 'consent.lock');
    const barrier = join(root, 'continue');
    mkdirSync(lock);
    const pending = writer('automaticYes', b, barrier);
    let exit: number | null;
    try {
      expect(await ready(pending.child)).toBe('waiting\n');
      rmdirSync(lock);
      expect(consent().machineOff(root).ok).toBe(true);
    } finally {
      writeFileSync(barrier, '');
      exit = await pending.done;
    }
    expect(exit).toBe(0);
    expect(saved()).toEqual({ ...model, all: false, projects: { [a]: { ...entry, state: 'no' } } });
  });
});
