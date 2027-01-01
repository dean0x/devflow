/**
 * tests/fixtures/settings-switch-table.ts
 *
 * THE shared fixture table for the narrow-only knowledge switch
 * (D-FEATURES-NARROW-ONLY, src/core/feature-switch.ts). Each row is a machine
 * manifest plus the raw bytes of a worktree's `.devflow/project.json` and
 * `.devflow/config.json`, and the result resolve-settings.cjs must reach
 * (tests/evidence-policy/settings-mode.test.ts).
 *
 * The switch is on iff the machine switch is on AND neither file's
 * `features.knowledge` is the literal `false`. Only a literal `false` narrows; the
 * retired top-level keys (`memory`, `learning`, `knowledge`, `decisions`) never
 * do, in either file (TP-49).
 *
 * Rows are data, never code: `project`/`personal` are the exact file bytes, or
 * null for "no file".
 *
 * A row marked `unreadable` holds a file that EXISTS but is not a JSON object
 * within the parser's byte rules (unparseable, not an object, a BOM, a NUL, over
 * 4096 bytes), and names the first such layer. Such a file narrows nothing, so
 * `expect` is what the fold reaches. resolveSettings itself goes further: an
 * unreadable file fails every field closed except the compliance lens, which
 * stays the union of every readable layer — the machine's, the default branch's
 * and a readable project.json's (D-SETTINGS-LINE whole-file rule, D-LENS-UNION) —
 * so settings-mode.test.ts holds those rows to the fail-closed switch instead.
 */

/** A project.json of exactly `bytes` UTF-8 bytes that narrows knowledge when parsed. */
function paddedTo(bytes: number, filler = 'x'): string {
  const head = '{"features":{"knowledge":false},"pad":"';
  const tail = '"}';
  const fillerBytes = Buffer.byteLength(filler, 'utf8');
  const room = bytes - Buffer.byteLength(head + tail, 'utf8');
  const text = head + filler.repeat(Math.floor(room / fillerBytes)) + 'x'.repeat(room % fillerBytes) + tail;
  if (Buffer.byteLength(text, 'utf8') !== bytes) throw new Error(`paddedTo(${bytes}) produced the wrong size`);
  return text;
}

export interface SwitchRow {
  readonly name: string;
  /** The parsed ~/.devflow/manifest.json, or undefined for "no manifest". */
  readonly manifest: unknown;
  readonly project: string | null;
  readonly personal: string | null;
  readonly expect: { readonly knowledge: boolean };
  /** The first repository layer whose file exists but cannot be read as a JSON object. */
  readonly unreadable?: 'project' | 'personal';
}

const ON = { knowledge: true } as const;
const OFF = { knowledge: false } as const;

/** A manifest with the switch on. */
export const MANIFEST_ON = { version: '2.5.0', features: { knowledge: true } };

export const SETTINGS_SWITCH_TABLE: readonly SwitchRow[] = [
  { name: 'no files, no manifest', manifest: undefined, project: null, personal: null, expect: ON },
  { name: 'no files', manifest: MANIFEST_ON, project: null, personal: null, expect: ON },

  // Machine layer (the manifest).
  {
    name: 'machine off wins over a literal true in both files',
    manifest: { features: { knowledge: false } },
    project: '{"features":{"knowledge":true}}',
    personal: '{"features":{"knowledge":true}}',
    expect: OFF,
  },
  {
    name: 'the machine pre-rename kb:false switches knowledge off',
    manifest: { features: { kb: false } },
    project: null,
    personal: null,
    expect: OFF,
  },
  {
    name: 'machine knowledge:true beats the pre-rename kb:false',
    manifest: { features: { knowledge: true, kb: false } },
    project: null,
    personal: null,
    expect: ON,
  },
  {
    name: 'a non-boolean machine knowledge lets the pre-rename kb:false decide',
    manifest: { features: { knowledge: 'x', kb: false } },
    project: null,
    personal: null,
    expect: OFF,
  },
  {
    name: 'a non-boolean machine knowledge alone is ignored: the switch stays on',
    manifest: { features: { knowledge: 'false' } },
    project: null,
    personal: null,
    expect: ON,
  },

  // Repository layers (project.json and config.json).
  {
    name: 'project knowledge:false narrows',
    manifest: MANIFEST_ON,
    project: '{"version":1,"features":{"knowledge":false}}',
    personal: null,
    expect: OFF,
  },
  {
    name: 'personal knowledge:false narrows',
    manifest: MANIFEST_ON,
    project: null,
    personal: '{"reviewPublication":"auto","features":{"knowledge":false}}',
    expect: OFF,
  },
  {
    name: 'a string "false" is not a literal false',
    manifest: MANIFEST_ON,
    project: '{"features":{"knowledge":"false"}}',
    personal: '{"features":{"knowledge":0}}',
    expect: ON,
  },
  {
    name: 'legacy top-level keys in project.json are ignored',
    manifest: MANIFEST_ON,
    project: '{"memory":false,"learning":false,"knowledge":false,"decisions":false}',
    personal: null,
    expect: ON,
  },
  {
    name: 'legacy top-level keys in config.json are ignored',
    manifest: MANIFEST_ON,
    project: null,
    personal: '{"reviewPublication":"auto","memory":false,"knowledge":false,"decisions":false}',
    expect: ON,
  },
  {
    name: 'the pre-rename features.kb in a repository file narrows nothing',
    manifest: MANIFEST_ON,
    project: '{"features":{"kb":false}}',
    personal: '{"features":{"kb":false}}',
    expect: ON,
  },
  {
    name: 'a "false" inside an unrelated string narrows nothing',
    manifest: MANIFEST_ON,
    project: '{"note":"features.knowledge:false","features":{}}',
    personal: null,
    expect: ON,
  },
  {
    name: 'features that is not an object narrows nothing',
    manifest: MANIFEST_ON,
    project: '{"features":false}',
    personal: '{"features":[false]}',
    expect: ON,
  },
  {
    name: 'whitespace inside the literal false still narrows',
    manifest: MANIFEST_ON,
    project: '{ "features" : { "knowledge" :\n false } }',
    personal: null,
    expect: OFF,
  },
  {
    name: 'a \\u-escaped features key and switch still narrow',
    manifest: MANIFEST_ON,
    project: '{"f\\u0065atures":{"knowl\\u0065dge":false}}',
    personal: null,
    expect: OFF,
  },
  {
    name: 'a nested object before the switch still narrows',
    manifest: MANIFEST_ON,
    project: '{"features":{"future":{"a":{"b":1}},"knowledge":false}}',
    personal: null,
    expect: OFF,
  },
  {
    name: 'a duplicated features.knowledge narrows nothing',
    manifest: MANIFEST_ON,
    project: '{"features":{"knowledge":false,"knowledge":false}}',
    personal: null,
    expect: ON,
  },
  {
    name: 'an unparseable project.json narrows nothing',
    manifest: MANIFEST_ON,
    project: '{"features":{"knowledge":false}',
    personal: null,
    expect: ON,
    unreadable: 'project',
  },
  {
    name: 'an unparseable config.json narrows nothing',
    manifest: MANIFEST_ON,
    project: null,
    personal: '{"features":{"knowledge":false}',
    expect: ON,
    unreadable: 'personal',
  },
  {
    name: 'a project.json that is a JSON array narrows nothing',
    manifest: MANIFEST_ON,
    project: '[{"features":{"knowledge":false}}]',
    personal: null,
    expect: ON,
    unreadable: 'project',
  },
  {
    name: 'a byte-order mark makes the file invalid',
    manifest: MANIFEST_ON,
    project: '\uFEFF{"features":{"knowledge":false}}',
    personal: null,
    expect: ON,
    unreadable: 'project',
  },
  {
    name: 'a NUL byte makes the file invalid',
    manifest: MANIFEST_ON,
    project: '{"features":{"knowledge":false}}\u0000',
    personal: '{"features":{"knowledge":\u0000false}}',
    expect: ON,
    unreadable: 'project',
  },
  {
    name: 'a file of exactly 4096 bytes still narrows',
    manifest: MANIFEST_ON,
    project: paddedTo(4096),
    personal: null,
    expect: OFF,
  },
  {
    name: 'a file of 4097 bytes narrows nothing',
    manifest: MANIFEST_ON,
    project: paddedTo(4097),
    personal: null,
    expect: ON,
    unreadable: 'project',
  },
  {
    name: 'multi-byte text past 4096 bytes narrows nothing',
    manifest: MANIFEST_ON,
    project: paddedTo(4098, '\u00e9'),
    personal: null,
    expect: ON,
    unreadable: 'project',
  },
];
