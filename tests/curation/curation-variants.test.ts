/**
 * Unit tests for src/core/curation-variants.ts: the splitter that turns one
 * compiled prompt body into its variants, on three marker axes (curation,
 * compliance and tdd) (D-LEARNING-VARIANTS; AC-127, AC-134).
 *
 * Every refusal is shown by a known-bad probe: a seeded body that must be refused
 * with that kind and that line, so a splitter that stopped refusing is named here.
 * Every arm of the happy path is asserted on exact bytes, because the contract is
 * byte-for-byte: a marker line goes whole, every other line stays as written.
 */

import { describe, it, expect } from 'vitest';
import {
  CURATION_COMPLIANCE_TDD_OFF_OUTPUT_DIR,
  ALL_SWITCHES_ON,
  BOTH_OFF_OUTPUT_DIR,
  COMPLIANCE_OFF_OUTPUT_DIR,
  COMPLIANCE_TDD_OFF_OUTPUT_DIR,
  CURATION_OFF_OUTPUT_DIR,
  CURATION_TDD_OFF_OUTPUT_DIR,
  LEGACY_OFF_OUTPUT_DIR,
  OFF_OUTPUT_DIRS,
  OFF_VARIANT_KEYS,
  ORIGINAL_AXES,
  TDD_OFF_OUTPUT_DIR,
  VARIANT_AXES,
  VARIANT_KEYS,
  VARIANT_MANIFEST_REL_PATH,
  VARIANT_MANIFEST_VERSION,
  VARIANT_MARKER_RE,
  consultedOffKeys,
  containsComplianceMarker,
  containsCurationMarker,
  containsTddMarker,
  containsVariantMarker,
  describeVariantManifestError,
  describeVariantManifestParseError,
  describeVariantSplitError,
  emittedVariantKeys,
  machineSwitches,
  machineVariantKey,
  MAX_VARIANT_MANIFEST_HOSTS,
  offAxesOf,
  parseVariantManifest,
  perAxis,
  renderVariantManifest,
  requiredComplianceVariantFiles,
  sameSwitches,
  splitVariants,
  variantArm,
  variantOffRelPath,
  type OffVariantKey,
  type VariantAxis,
  type VariantKey,
  type VariantManifestHost,
  type VariantSplit,
  type VariantSplitError,
  type VariantSwitches,
} from '../../src/core/curation-variants.js';

const ON = '<!-- curation:on -->';
const OFF = '<!-- curation:off -->';
const END = '<!-- curation:end -->';
const CON = '<!-- compliance:on -->';
const COFF = '<!-- compliance:off -->';
const CEND = '<!-- compliance:end -->';
const TON = '<!-- tdd:on -->';
const TOFF = '<!-- tdd:off -->';
const TEND = '<!-- tdd:end -->';

/** The four variants that keep tdd on, each with the variant that also turns tdd off. */
const TDD_OFF_OF = {
  on: 'tdd-off',
  'curation-off': 'curation-tdd-off',
  'compliance-off': 'compliance-tdd-off',
  'both-off': 'curation-compliance-tdd-off',
} as const;

type TddOnKey = keyof typeof TDD_OFF_OF;

/** Every machine switch state, one record per combination, built without the module under test. */
const MACHINE_STATES: readonly VariantSwitches[] = [true, false].flatMap(curation =>
  [true, false].flatMap(compliance => [true, false].flatMap(tdd => [true, false].map(design => ({ curation, compliance, tdd, design })))),
);

/** Every set of axes a host can carry arms on. */
const ARM_SETS: readonly Readonly<Record<VariantAxis, boolean>>[] = MACHINE_STATES;

/** Join lines the way a file holds them, ending in a newline. */
function body(...lines: string[]): string {
  return `${lines.join('\n')}\n`;
}

/** The curation axis of a split with compliance on: the two curation bodies and the curation flag. */
interface CurationView {
  readonly on: string;
  readonly off: string;
  readonly hasArms: boolean;
}

/** Split on both axes and unwrap, failing the test (not throwing in the module) on a refusal. */
function splitBoth(text: string): VariantSplit {
  const result = splitVariants(text);
  if (!result.ok) throw new Error(`expected a split, got ${JSON.stringify(result.error)}`);
  return result.value;
}

/**
 * Split a body that has no tdd arm and read the four variants that keep tdd on, with the
 * curation and compliance flags. The four variants that turn tdd off must be the same bytes,
 * and tdd must have no arm, so this view also pins what a tdd axis does to a body without one.
 */
function twoAxisView(text: string): {
  readonly bodies: Readonly<Record<TddOnKey, string>>;
  readonly hasArms: Readonly<Record<'curation' | 'compliance', boolean>>;
} {
  const { bodies, hasArms } = splitBoth(text);
  expect(hasArms.tdd, 'a body with no tdd marker has no tdd arm').toBe(false);
  const keys = Object.keys(TDD_OFF_OF) as TddOnKey[];
  for (const key of keys) expect(bodies[TDD_OFF_OF[key]], `${TDD_OFF_OF[key]} equals ${key}`).toBe(bodies[key]);
  return {
    bodies: { on: bodies.on, 'curation-off': bodies['curation-off'], 'compliance-off': bodies['compliance-off'], 'both-off': bodies['both-off'] },
    hasArms: { curation: hasArms.curation, compliance: hasArms.compliance },
  };
}

/** Split and read the curation axis alone: the `on` body, the `curation-off` body and the curation flag. */
function split(text: string): CurationView {
  const { bodies, hasArms } = splitBoth(text);
  return { on: bodies.on, off: bodies['curation-off'], hasArms: hasArms.curation };
}

/** Split on both axes and unwrap the refusal. */
function refusal(text: string): VariantSplitError {
  const result = splitVariants(text);
  if (result.ok) throw new Error(`expected a refusal, got a split with hasArms=${JSON.stringify(result.value.hasArms)}`);
  return result.error;
}

describe('a body with no marker', () => {
  it.each([
    ['empty', ''],
    ['one line, no newline', 'Just text.'],
    ['two paragraphs with a trailing newline', 'One.\n\nTwo.\n'],
    ['a curation word that is not a marker', 'Curation is on; see curation:on in the docs.\n'],
  ])('%s: both variants are the body, hasArms is false', (_label, text) => {
    expect(split(text)).toEqual({ on: text, off: text, hasArms: false });
  });
});

describe('arms and else', () => {
  it('an on arm is kept in the on variant and dropped from the off variant, marker lines removed whole', () => {
    const text = body('Before.', ON, 'Decisions line.', END, 'After.');
    expect(split(text)).toEqual({
      on: body('Before.', 'Decisions line.', 'After.'),
      off: body('Before.', 'After.'),
      hasArms: true,
    });
  });

  it('an off arm with no on arm before it is kept only in the off variant', () => {
    const text = body('Before.', OFF, 'No decisions are loaded.', END, 'After.');
    expect(split(text)).toEqual({
      on: body('Before.', 'After.'),
      off: body('Before.', 'No decisions are loaded.', 'After.'),
      hasArms: true,
    });
  });

  it('an off arm directly after an on arm is its else', () => {
    const text = body('Before.', ON, 'On text.', OFF, 'Off text.', END, 'After.');
    expect(split(text)).toEqual({
      on: body('Before.', 'On text.', 'After.'),
      off: body('Before.', 'Off text.', 'After.'),
      hasArms: true,
    });
  });

  it('keeps several arms in order and shares the lines between them', () => {
    const text = body('A', ON, 'on-1', END, 'B', ON, 'on-2', OFF, 'off-2', END, 'C', OFF, 'off-3', END, 'D');
    expect(split(text)).toEqual({
      on: body('A', 'on-1', 'B', 'on-2', 'C', 'D'),
      off: body('A', 'B', 'off-2', 'C', 'off-3', 'D'),
      hasArms: true,
    });
  });

  it('an arm holds many lines, blank lines inside it included', () => {
    const text = body('Before.', ON, '', 'Paragraph one.', '', 'Paragraph two.', END, '', 'After.');
    expect(split(text)).toEqual({
      on: body('Before.', '', 'Paragraph one.', '', 'Paragraph two.', '', 'After.'),
      off: body('Before.', '', 'After.'),
      hasArms: true,
    });
  });

  it('keeps no trailing newline when the body has none', () => {
    const text = [ON, 'on', OFF, 'off', END, 'tail'].join('\n');
    expect(split(text)).toEqual({ on: 'on\ntail', off: 'off\ntail', hasArms: true });
  });

  it('an arm at the very end of the body leaves the final newline in place', () => {
    const text = body('Head.', ON, 'on', END);
    expect(split(text)).toEqual({ on: body('Head.', 'on'), off: body('Head.'), hasArms: true });
  });
});

describe('where a marker may sit', () => {
  it('an indented marker is a marker, and the arm keeps its own indentation', () => {
    const text = body('- item', `  ${ON}`, '  - nested decisions item', `\t${END}`, '- next');
    expect(split(text)).toEqual({
      on: body('- item', '  - nested decisions item', '- next'),
      off: body('- item', '- next'),
      hasArms: true,
    });
  });

  it('trailing spaces and tabs after a marker are part of the marker line', () => {
    const text = body(`${ON}  \t`, 'on', `${OFF} `, 'off', `${END}\t`);
    expect(split(text)).toEqual({ on: body('on'), off: body('off'), hasArms: true });
  });

  it('a marker inside a fenced block splits the fence body and keeps both fence lines', () => {
    const text = body(
      '```js',
      'const a = 1',
      ON,
      'const DECISIONS_CONTEXT = load()',
      OFF,
      'const DECISIONS_CONTEXT = "(none)"',
      END,
      'run(a)',
      '```',
    );
    expect(split(text)).toEqual({
      on: body('```js', 'const a = 1', 'const DECISIONS_CONTEXT = load()', 'run(a)', '```'),
      off: body('```js', 'const a = 1', 'const DECISIONS_CONTEXT = "(none)"', 'run(a)', '```'),
      hasArms: true,
    });
  });

  it('a marker inside an agent frontmatter block splits its skills list', () => {
    const text = body(
      '---',
      'name: Code',
      'skills:',
      '  - devflow:git',
      ON,
      '  - devflow:apply-decisions',
      END,
      '  - devflow:testing',
      '---',
      '',
      '# Code',
    );
    expect(split(text)).toEqual({
      on: body('---', 'name: Code', 'skills:', '  - devflow:git', '  - devflow:apply-decisions', '  - devflow:testing', '---', '', '# Code'),
      off: body('---', 'name: Code', 'skills:', '  - devflow:git', '  - devflow:testing', '---', '', '# Code'),
      hasArms: true,
    });
  });

  it('a body with CRLF line endings splits the same way and keeps the carriage returns it does not drop', () => {
    const text = `Before.\r\n${ON}\r\non\r\n${OFF}\r\noff\r\n${END}\r\nAfter.\r\n`;
    expect(split(text)).toEqual({
      on: 'Before.\r\non\r\nAfter.\r\n',
      off: 'Before.\r\noff\r\nAfter.\r\n',
      hasArms: true,
    });
  });

  it('VARIANT_MARKER_RE matches exactly the six whole-line markers, and names the axis and the word', () => {
    for (const axis of ['curation', 'compliance']) {
      for (const word of ['on', 'off', 'end']) {
        const bare = VARIANT_MARKER_RE.exec(`<!-- ${axis}:${word} -->`);
        expect([bare?.[1], bare?.[2]]).toEqual([axis, word]);
        const padded = VARIANT_MARKER_RE.exec(`\t  <!-- ${axis}:${word} -->  \t`);
        expect([padded?.[1], padded?.[2]]).toEqual([axis, word]);
      }
    }
    for (const notMarker of [
      '<!-- curation:on --> trailing text',
      'leading text <!-- curation:on -->',
      '<!--curation:on-->',
      '<!-- curation:ON -->',
      '<!-- curation:else -->',
      '<!-- curation: on -->',
      '<!-- compliance:on --> trailing text',
      'leading text <!-- compliance:end -->',
      '<!--compliance:on-->',
      '<!-- compliance:ON -->',
      '<!-- compliance:else -->',
      '<!-- compliance: on -->',
      '<!-- privacy:on -->',
      '',
    ]) {
      expect(VARIANT_MARKER_RE.test(notMarker), JSON.stringify(notMarker)).toBe(false);
    }
  });
});

describe('what the splitter refuses (known-bad probes, AC-134)', () => {
  it('nesting: an on arm inside an on arm', () => {
    expect(refusal(body('a', ON, 'x', ON, 'y', END, END))).toEqual({
      kind: 'nested-arm', axis: 'curation', line: 4, arm: 'on', openedAt: 2,
    });
  });

  it('nesting: an on arm inside an off arm', () => {
    expect(refusal(body(OFF, 'x', ON, 'y', END, END))).toEqual({
      kind: 'nested-arm', axis: 'curation', line: 3, arm: 'off', openedAt: 1,
    });
  });

  it('nesting: a second off in one arm', () => {
    expect(refusal(body(ON, 'x', OFF, 'y', OFF, 'z', END))).toEqual({
      kind: 'repeated-off', axis: 'curation', line: 5, openedAt: 3,
    });
    expect(refusal(body(OFF, 'y', OFF, 'z', END))).toEqual({
      kind: 'repeated-off', axis: 'curation', line: 3, openedAt: 1,
    });
  });

  it('an end with no open arm', () => {
    expect(refusal(body('a', END, 'b'))).toEqual({ kind: 'unopened-end', axis: 'curation', line: 2 });
  });

  it('an end after an arm already closed', () => {
    expect(refusal(body(ON, 'x', END, END))).toEqual({ kind: 'unopened-end', axis: 'curation', line: 4 });
  });

  it('an unclosed on arm and an unclosed off arm', () => {
    expect(refusal(body('a', ON, 'x', 'b'))).toEqual({
      kind: 'unclosed-arm', axis: 'curation', arm: 'on', openedAt: 2,
    });
    expect(refusal(body('a', ON, 'x', OFF, 'y'))).toEqual({
      kind: 'unclosed-arm', axis: 'curation', arm: 'off', openedAt: 4,
    });
  });

  it('an empty arm: no line between the markers', () => {
    expect(refusal(body(ON, END))).toEqual({
      kind: 'empty-arm', axis: 'curation', arm: 'on', openedAt: 1, closedAt: 2,
    });
    expect(refusal(body('a', OFF, END))).toEqual({
      kind: 'empty-arm', axis: 'curation', arm: 'off', openedAt: 2, closedAt: 3,
    });
  });

  it('an empty arm: only blank lines between the markers', () => {
    expect(refusal(body(ON, '', '  ', '\t', END))).toEqual({
      kind: 'empty-arm', axis: 'curation', arm: 'on', openedAt: 1, closedAt: 5,
    });
  });

  it('an empty on arm before an else, and an empty else', () => {
    expect(refusal(body(ON, OFF, 'y', END))).toEqual({
      kind: 'empty-arm', axis: 'curation', arm: 'on', openedAt: 1, closedAt: 2,
    });
    expect(refusal(body(ON, 'x', OFF, END))).toEqual({
      kind: 'empty-arm', axis: 'curation', arm: 'off', openedAt: 3, closedAt: 4,
    });
  });

  it('a stray marker: a marker attempt that is not a whole line', () => {
    expect(refusal(body('a', `text ${ON}`, 'b'))).toEqual({
      kind: 'stray-marker', axis: 'curation', line: 2, text: `text ${ON}`,
    });
    expect(refusal(body('<!--curation:on-->'))).toEqual({
      kind: 'stray-marker', axis: 'curation', line: 1, text: '<!--curation:on-->',
    });
    expect(refusal(body('<!-- Curation:End -->'))).toEqual({
      kind: 'stray-marker', axis: 'curation', line: 1, text: '<!-- Curation:End -->',
    });
  });

  it('a stray marker inside an open arm is refused too, and a long stray line is quoted short', () => {
    const long = `${'x'.repeat(200)} ${ON}`;
    const error = refusal(body(ON, 'content', long, END));
    expect(error.kind).toBe('stray-marker');
    expect(error.kind === 'stray-marker' && error.text.length).toBe(80);
  });

  it('a retired marker is refused in any spacing or case, whole line or embedded (TP-4)', () => {
    const spellings = [
      '<!-- learning:on -->',
      '<!-- learning:off -->',
      '<!-- learning:end -->',
      '<!--learning:on-->',
      '<!-- Learning:End -->',
      '<!-- LEARNING : OFF -->',
      '\t<!--   learning :on-->  ',
      'text <!-- learning:on --> more text',
    ];
    for (const spelling of spellings) {
      expect(refusal(body('a', spelling, 'b')), JSON.stringify(spelling)).toEqual({
        kind: 'legacy-marker', line: 2, text: spelling.trim(),
      });
    }
  });

  it('a retired marker is never an alias: it is refused inside a current arm and beside current markers', () => {
    expect(refusal(body(ON, 'content', '<!-- learning:off -->', 'other', END))).toEqual({
      kind: 'legacy-marker', line: 3, text: '<!-- learning:off -->',
    });
    expect(refusal(body('<!-- learning:on -->', 'content', END))).toEqual({
      kind: 'legacy-marker', line: 1, text: '<!-- learning:on -->',
    });
  });

  it('a refusal returns no partial split', () => {
    const result = splitVariants(body(ON, 'x'));
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('value');
  });
});

describe('the split on curation and compliance (TP-1)', () => {
  it('yields four bodies that keep tdd on, keeping a line only where every open arm matches', () => {
    const text = body('Head.', ON, 'c-on', OFF, 'c-off', END, 'Mid.', CON, 'p-on', COFF, 'p-off', CEND, 'Tail.');
    expect(twoAxisView(text)).toEqual({
      bodies: {
        on: body('Head.', 'c-on', 'Mid.', 'p-on', 'Tail.'),
        'curation-off': body('Head.', 'c-off', 'Mid.', 'p-on', 'Tail.'),
        'compliance-off': body('Head.', 'c-on', 'Mid.', 'p-off', 'Tail.'),
        'both-off': body('Head.', 'c-off', 'Mid.', 'p-off', 'Tail.'),
      },
      hasArms: { curation: true, compliance: true },
    });
  });

  it('keys the bodies by exactly the eight variant names, the four older ones first and unchanged', () => {
    expect([...VARIANT_KEYS]).toEqual([
      'on', 'curation-off', 'compliance-off', 'both-off',
      'tdd-off', 'curation-tdd-off', 'compliance-tdd-off', 'curation-compliance-tdd-off',
      'design-off', 'curation-design-off', 'compliance-design-off', 'curation-compliance-design-off',
      'tdd-design-off', 'curation-tdd-design-off', 'compliance-tdd-design-off', 'curation-compliance-tdd-design-off',
    ]);
    expect(Object.keys(splitBoth('Just text.\n').bodies).sort()).toEqual([...VARIANT_KEYS].sort());
  });

  it('reports one hasArms flag per axis', () => {
    expect(splitBoth(body('a', ON, 'x', END)).hasArms).toEqual({ curation: true, compliance: false, tdd: false, design: false });
    expect(splitBoth(body('a', CON, 'x', CEND)).hasArms).toEqual({ curation: false, compliance: true, tdd: false, design: false });
    expect(splitBoth(body('a', TON, 'x', TEND)).hasArms).toEqual({ curation: false, compliance: false, tdd: true, design: false });
    expect(splitBoth(body('a', '<!-- design:on -->', 'x', '<!-- design:end -->')).hasArms)
      .toEqual({ curation: false, compliance: false, tdd: false, design: true });
    expect(splitBoth(body('a', 'b')).hasArms).toEqual({ curation: false, compliance: false, tdd: false, design: false });
  });

  it('a body with no marker is every variant, byte for byte', () => {
    for (const text of ['', 'Just text.', 'One.\n\nTwo.\n', 'The compliance:on setting; <!-- an ordinary comment -->\n']) {
      const { bodies } = splitBoth(text);
      for (const key of VARIANT_KEYS) expect(bodies[key], `${key}: ${JSON.stringify(text)}`).toBe(text);
    }
  });

  it('a compliance arm has an else, and a standalone off arm is kept only where compliance is off', () => {
    const text = body('Head.', CON, 'p-on', COFF, 'p-off', CEND, COFF, 'only-off', CEND, 'Tail.');
    expect(twoAxisView(text).bodies).toEqual({
      on: body('Head.', 'p-on', 'Tail.'),
      'curation-off': body('Head.', 'p-on', 'Tail.'),
      'compliance-off': body('Head.', 'p-off', 'only-off', 'Tail.'),
      'both-off': body('Head.', 'p-off', 'only-off', 'Tail.'),
    });
  });

  it('compliance markers keep their indentation rules: indented, inside a fence, with CRLF', () => {
    const fenced = body('```', 'a', `  ${CON}`, '  p-on', `\t${COFF}`, '  p-off', `${CEND}  `, '```');
    expect(splitBoth(fenced).bodies.on).toBe(body('```', 'a', '  p-on', '```'));
    expect(splitBoth(fenced).bodies['compliance-off']).toBe(body('```', 'a', '  p-off', '```'));
    const crlf = `Before.\r\n${CON}\r\non\r\n${COFF}\r\noff\r\n${CEND}\r\nAfter.\r\n`;
    expect(splitBoth(crlf).bodies.on).toBe('Before.\r\non\r\nAfter.\r\n');
    expect(splitBoth(crlf).bodies['both-off']).toBe('Before.\r\noff\r\nAfter.\r\n');
  });

  it('both curation bodies keep the compliance-on side, and a compliance arm alone leaves the curation flag false', () => {
    const text = body('Head.', ON, 'c-on', OFF, 'c-off', END, CON, 'p-on', COFF, 'p-off', CEND, 'Tail.');
    const { bodies, hasArms } = twoAxisView(text);
    expect(bodies.on).toBe(body('Head.', 'c-on', 'p-on', 'Tail.'));
    expect(bodies['curation-off']).toBe(body('Head.', 'c-off', 'p-on', 'Tail.'));
    expect(hasArms.curation).toBe(true);
    expect(splitBoth(body('Head.', CON, 'p-on', COFF, 'p-off', CEND)).hasArms.curation).toBe(false);
  });
});

describe('a body with no compliance marker (TP-2)', () => {
  const CASES: ReadonlyArray<readonly [label: string, text: string, wantOn: string, wantOff: string]> = [
    ['no marker at all', 'One.\n\nTwo.\n', 'One.\n\nTwo.\n', 'One.\n\nTwo.\n'],
    [
      'an on arm with its else',
      body('Before.', ON, 'On text.', OFF, 'Off text.', END, 'After.'),
      body('Before.', 'On text.', 'After.'),
      body('Before.', 'Off text.', 'After.'),
    ],
    [
      'several arms and a standalone off arm',
      body('A', ON, 'on-1', END, 'B', ON, 'on-2', OFF, 'off-2', END, 'C', OFF, 'off-3', END, 'D'),
      body('A', 'on-1', 'B', 'on-2', 'C', 'D'),
      body('A', 'B', 'off-2', 'C', 'off-3', 'D'),
    ],
    [
      'indented markers in a list',
      body('- item', `  ${ON}`, '  - nested decisions item', `\t${END}`, '- next'),
      body('- item', '  - nested decisions item', '- next'),
      body('- item', '- next'),
    ],
    [
      'CRLF line endings',
      `Before.\r\n${ON}\r\non\r\n${OFF}\r\noff\r\n${END}\r\nAfter.\r\n`,
      'Before.\r\non\r\nAfter.\r\n',
      'Before.\r\noff\r\nAfter.\r\n',
    ],
  ];

  it.each(CASES)('%s: the curation bytes are the same in both compliance states', (_label, text, wantOn, wantOff) => {
    const { bodies, hasArms } = splitBoth(text);
    expect(bodies.on).toBe(wantOn);
    expect(bodies['compliance-off']).toBe(wantOn);
    expect(bodies['curation-off']).toBe(wantOff);
    expect(bodies['both-off']).toBe(wantOff);
    expect(hasArms.compliance).toBe(false);
  });
});

describe('what the split refuses on curation and compliance (TP-3)', () => {
  it('nesting within one axis: a compliance on arm inside a compliance arm', () => {
    expect(refusal(body('a', CON, 'x', CON, 'y', CEND, CEND))).toEqual({
      kind: 'nested-arm', axis: 'compliance', line: 4, arm: 'on', openedAt: 2,
    });
    expect(refusal(body(COFF, 'x', CON, 'y', CEND, CEND))).toEqual({
      kind: 'nested-arm', axis: 'compliance', line: 3, arm: 'off', openedAt: 1,
    });
  });

  it('nesting within one axis is refused even when an arm of the other axis sits between', () => {
    expect(refusal(body(CON, ON, 'x', CON, 'y', CEND, END, CEND))).toEqual({
      kind: 'nested-arm', axis: 'compliance', line: 4, arm: 'on', openedAt: 1,
    });
    expect(refusal(body(ON, CON, 'x', ON, 'y', END, CEND, END))).toEqual({
      kind: 'nested-arm', axis: 'curation', line: 4, arm: 'on', openedAt: 1,
    });
  });

  it('a second compliance off in one arm', () => {
    expect(refusal(body(CON, 'x', COFF, 'y', COFF, 'z', CEND))).toEqual({
      kind: 'repeated-off', axis: 'compliance', line: 5, openedAt: 3,
    });
  });

  it('interleaved arms: the outer arm closes before the inner one', () => {
    expect(refusal(body(ON, 'x', CON, 'y', END, 'z', CEND))).toEqual({
      kind: 'interleaved-arm', axis: 'curation', marker: 'end', line: 5, openedAt: 1, innerAxis: 'compliance', innerOpenedAt: 3,
    });
    expect(refusal(body(CON, 'x', ON, 'y', CEND, 'z', END))).toEqual({
      kind: 'interleaved-arm', axis: 'compliance', marker: 'end', line: 5, openedAt: 1, innerAxis: 'curation', innerOpenedAt: 3,
    });
  });

  it('interleaved arms: the outer arm turns to its else while the inner one is open', () => {
    expect(refusal(body(ON, 'x', CON, 'y', OFF, 'z', END, 'w', CEND))).toEqual({
      kind: 'interleaved-arm', axis: 'curation', marker: 'off', line: 5, openedAt: 1, innerAxis: 'compliance', innerOpenedAt: 3,
    });
  });

  it('an empty compliance arm: no line, or only blank lines, between the markers', () => {
    expect(refusal(body(CON, CEND))).toEqual({
      kind: 'empty-arm', axis: 'compliance', arm: 'on', openedAt: 1, closedAt: 2,
    });
    expect(refusal(body('a', COFF, '', '  ', CEND))).toEqual({
      kind: 'empty-arm', axis: 'compliance', arm: 'off', openedAt: 2, closedAt: 5,
    });
    expect(refusal(body(CON, COFF, 'y', CEND))).toEqual({
      kind: 'empty-arm', axis: 'compliance', arm: 'on', openedAt: 1, closedAt: 2,
    });
    expect(refusal(body(CON, 'x', COFF, CEND))).toEqual({
      kind: 'empty-arm', axis: 'compliance', arm: 'off', openedAt: 3, closedAt: 4,
    });
  });

  it('an empty arm inside an arm of the other axis is still empty', () => {
    expect(refusal(body(ON, 'x', CON, CEND, END))).toEqual({
      kind: 'empty-arm', axis: 'compliance', arm: 'on', openedAt: 3, closedAt: 4,
    });
  });

  it('an unclosed compliance arm, and the innermost one when two are open', () => {
    expect(refusal(body('a', CON, 'x', 'b'))).toEqual({
      kind: 'unclosed-arm', axis: 'compliance', arm: 'on', openedAt: 2,
    });
    expect(refusal(body('a', CON, 'x', COFF, 'y'))).toEqual({
      kind: 'unclosed-arm', axis: 'compliance', arm: 'off', openedAt: 4,
    });
    expect(refusal(body(ON, 'x', CON, 'y'))).toEqual({
      kind: 'unclosed-arm', axis: 'compliance', arm: 'on', openedAt: 3,
    });
    expect(refusal(body(ON, 'x', CON, 'y', CEND))).toEqual({
      kind: 'unclosed-arm', axis: 'curation', arm: 'on', openedAt: 1,
    });
  });

  it('a compliance end with no open compliance arm, whatever the other axis has open', () => {
    expect(refusal(body('a', CEND, 'b'))).toEqual({ kind: 'unopened-end', axis: 'compliance', line: 2 });
    expect(refusal(body(CON, 'x', CEND, CEND))).toEqual({ kind: 'unopened-end', axis: 'compliance', line: 4 });
    expect(refusal(body(ON, 'x', CEND, END))).toEqual({ kind: 'unopened-end', axis: 'compliance', line: 3 });
  });

  it('a stray compliance marker: an attempt that is not a whole line', () => {
    for (const stray of [`text ${CON}`, '<!--compliance:on-->', '<!-- Compliance:End -->', '<!-- compliance:ON -->']) {
      expect(refusal(body('a', stray, 'b')), JSON.stringify(stray)).toEqual({
        kind: 'stray-marker', axis: 'compliance', line: 2, text: stray,
      });
    }
  });

  it('a stray compliance marker inside an open arm of the other axis, quoted short when long', () => {
    const error = refusal(body(ON, 'content', `${'x'.repeat(200)} ${CEND}`, END));
    expect(error.kind).toBe('stray-marker');
    expect(error.kind === 'stray-marker' && error.axis).toBe('compliance');
    expect(error.kind === 'stray-marker' && error.text.length).toBe(80);
  });

  it('a retired marker is refused beside compliance markers too', () => {
    expect(refusal(body(CON, 'content', '<!-- learning:off -->', CEND))).toEqual({
      kind: 'legacy-marker', line: 3, text: '<!-- learning:off -->',
    });
  });

  it('a refusal returns no partial split', () => {
    const result = splitVariants(body(CON, 'x'));
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('value');
  });
});

describe('what the split refuses on the tdd axis (TP-3)', () => {
  it('nesting within the tdd axis, even with an arm of another axis between', () => {
    expect(refusal(body('a', TON, 'x', TON, 'y', TEND, TEND))).toEqual({
      kind: 'nested-arm', axis: 'tdd', line: 4, arm: 'on', openedAt: 2,
    });
    expect(refusal(body(TOFF, 'x', TON, 'y', TEND, TEND))).toEqual({
      kind: 'nested-arm', axis: 'tdd', line: 3, arm: 'off', openedAt: 1,
    });
    expect(refusal(body(TON, CON, 'x', TON, 'y', TEND, CEND, TEND))).toEqual({
      kind: 'nested-arm', axis: 'tdd', line: 4, arm: 'on', openedAt: 1,
    });
  });

  it('a second tdd off in one arm', () => {
    expect(refusal(body(TON, 'x', TOFF, 'y', TOFF, 'z', TEND))).toEqual({
      kind: 'repeated-off', axis: 'tdd', line: 5, openedAt: 3,
    });
  });

  it('interleaved arms of tdd and each other axis, either one closing first', () => {
    expect(refusal(body(TON, 'x', CON, 'y', TEND, 'z', CEND))).toEqual({
      kind: 'interleaved-arm', axis: 'tdd', marker: 'end', line: 5, openedAt: 1, innerAxis: 'compliance', innerOpenedAt: 3,
    });
    expect(refusal(body(ON, 'x', TON, 'y', END, 'z', TEND))).toEqual({
      kind: 'interleaved-arm', axis: 'curation', marker: 'end', line: 5, openedAt: 1, innerAxis: 'tdd', innerOpenedAt: 3,
    });
    expect(refusal(body(TON, 'x', ON, 'y', TOFF, 'z', END, 'w', TEND))).toEqual({
      kind: 'interleaved-arm', axis: 'tdd', marker: 'off', line: 5, openedAt: 1, innerAxis: 'curation', innerOpenedAt: 3,
    });
  });

  it('an empty tdd arm, an unclosed one and an end with no arm', () => {
    expect(refusal(body(TON, TEND))).toEqual({ kind: 'empty-arm', axis: 'tdd', arm: 'on', openedAt: 1, closedAt: 2 });
    expect(refusal(body('a', TOFF, '', TEND))).toEqual({ kind: 'empty-arm', axis: 'tdd', arm: 'off', openedAt: 2, closedAt: 4 });
    expect(refusal(body('a', TON, 'x', 'b'))).toEqual({ kind: 'unclosed-arm', axis: 'tdd', arm: 'on', openedAt: 2 });
    expect(refusal(body('a', TEND, 'b'))).toEqual({ kind: 'unopened-end', axis: 'tdd', line: 2 });
    expect(refusal(body(TON, 'x', TEND, TEND))).toEqual({ kind: 'unopened-end', axis: 'tdd', line: 4 });
    expect(refusal(body(ON, 'x', TEND, END))).toEqual({ kind: 'unopened-end', axis: 'tdd', line: 3 });
  });

  it('a stray tdd marker: an attempt that is not a whole line', () => {
    for (const stray of [`text ${TON}`, '<!--tdd:on-->', '<!-- Tdd:End -->', '<!-- tdd:ON -->']) {
      expect(refusal(body('a', stray, 'b')), JSON.stringify(stray)).toEqual({
        kind: 'stray-marker', axis: 'tdd', line: 2, text: stray,
      });
    }
  });

  it('a line that attempts markers of two axes names the first axis in the fixed order', () => {
    expect(refusal(body('a', `${TON} and ${CON}`, 'b'))).toMatchObject({ kind: 'stray-marker', axis: 'compliance', line: 2 });
    expect(refusal(body('a', `${TON} and ${ON}`, 'b'))).toMatchObject({ kind: 'stray-marker', axis: 'curation', line: 2 });
  });

  it('names the tdd axis in the one-line description, and no other axis', () => {
    const errors: readonly VariantSplitError[] = [
      { kind: 'nested-arm', axis: 'tdd', line: 7, arm: 'on', openedAt: 3 },
      { kind: 'repeated-off', axis: 'tdd', line: 9, openedAt: 5 },
      { kind: 'unopened-end', axis: 'tdd', line: 11 },
      { kind: 'unclosed-arm', axis: 'tdd', arm: 'off', openedAt: 13 },
      { kind: 'empty-arm', axis: 'tdd', arm: 'on', openedAt: 15, closedAt: 16 },
      { kind: 'stray-marker', axis: 'tdd', line: 17, text: 'x <!-- tdd:on -->' },
    ];
    for (const error of errors) {
      const text = describeVariantSplitError(error);
      expect(text, error.kind).toMatch(/tdd/);
      expect(text, error.kind).not.toMatch(/curation|compliance/);
      expect(text.includes('\n'), error.kind).toBe(false);
    }
  });
});

describe('which refusal a line gets when it breaks more than one rule', () => {
  it('an end that closes an outer arm while an inner arm is open is an interleaving, not an empty arm', () => {
    expect(refusal(body(ON, CON, END, CEND))).toEqual({
      kind: 'interleaved-arm', axis: 'curation', marker: 'end', line: 3, openedAt: 1, innerAxis: 'compliance', innerOpenedAt: 2,
    });
  });

  it('an else that turns an outer arm while an inner arm is open is an interleaving, not an empty arm', () => {
    expect(refusal(body(ON, CON, OFF, 'y', CEND, END))).toEqual({
      kind: 'interleaved-arm', axis: 'curation', marker: 'off', line: 3, openedAt: 1, innerAxis: 'compliance', innerOpenedAt: 2,
    });
  });

  it('a second off in an arm with an inner arm open is a repeated off, not an interleaving', () => {
    expect(refusal(body(OFF, CON, 'x', OFF, CEND, END))).toEqual({
      kind: 'repeated-off', axis: 'curation', line: 4, openedAt: 1,
    });
  });

  it('a second on is a nesting even when the arm it sits in is still empty', () => {
    expect(refusal(body(ON, ON, 'x', END))).toEqual({
      kind: 'nested-arm', axis: 'curation', line: 2, arm: 'on', openedAt: 1,
    });
  });

  it('a line with a retired marker and a current marker attempt is refused as the retired marker', () => {
    const line = '<!-- learning:on --> <!-- curation:on -->';
    expect(refusal(body('a', line, 'b'))).toEqual({ kind: 'legacy-marker', line: 2, text: line });
  });

  it('a line that attempts markers of both axes is a stray curation marker', () => {
    const line = '<!-- compliance:on --> and <!-- curation:on -->';
    expect(refusal(body('a', line, 'b'))).toEqual({ kind: 'stray-marker', axis: 'curation', line: 2, text: line });
  });

  it('the first faulty line is the refusal, ahead of an arm the body leaves open', () => {
    expect(refusal(body(CON, 'x', '<!-- learning:on -->'))).toEqual({
      kind: 'legacy-marker', line: 3, text: '<!-- learning:on -->',
    });
    expect(refusal(body(END, CON))).toEqual({ kind: 'unopened-end', axis: 'curation', line: 1 });
  });
});

describe('one axis nested inside the other (TP-4)', () => {
  it('a compliance arm inside a curation arm, in both its on part and its else', () => {
    const text = body(
      'Head.', ON, 'c-on', CON, 'p-on', COFF, 'p-off', CEND, 'c-on-tail', OFF, 'c-off', END, 'Tail.',
    );
    expect(twoAxisView(text)).toEqual({
      bodies: {
        on: body('Head.', 'c-on', 'p-on', 'c-on-tail', 'Tail.'),
        'curation-off': body('Head.', 'c-off', 'Tail.'),
        'compliance-off': body('Head.', 'c-on', 'p-off', 'c-on-tail', 'Tail.'),
        'both-off': body('Head.', 'c-off', 'Tail.'),
      },
      hasArms: { curation: true, compliance: true },
    });
  });

  it('a curation arm inside a compliance arm', () => {
    const text = body('Head.', CON, 'p-on', ON, 'c-on', OFF, 'c-off', END, CEND, 'Tail.');
    expect(twoAxisView(text).bodies).toEqual({
      on: body('Head.', 'p-on', 'c-on', 'Tail.'),
      'curation-off': body('Head.', 'p-on', 'c-off', 'Tail.'),
      'compliance-off': body('Head.', 'Tail.'),
      'both-off': body('Head.', 'Tail.'),
    });
  });

  it('an outer arm whose only content is the inner arm is not empty', () => {
    const text = body('Head.', ON, CON, 'p', CEND, END, 'Tail.');
    expect(twoAxisView(text).bodies).toEqual({
      on: body('Head.', 'p', 'Tail.'),
      'curation-off': body('Head.', 'Tail.'),
      'compliance-off': body('Head.', 'Tail.'),
      'both-off': body('Head.', 'Tail.'),
    });
  });

  it('an inner arm inside the else of the outer axis', () => {
    const text = body('Head.', OFF, CON, 'q', COFF, 'r', CEND, END, 'Tail.');
    expect(twoAxisView(text).bodies).toEqual({
      on: body('Head.', 'Tail.'),
      'curation-off': body('Head.', 'q', 'Tail.'),
      'compliance-off': body('Head.', 'Tail.'),
      'both-off': body('Head.', 'r', 'Tail.'),
    });
  });

  it('two nested groups in one body, one nested each way', () => {
    const text = body('H', ON, 'a', CON, 'b', CEND, END, CON, 'c', ON, 'd', END, CEND, 'T');
    expect(twoAxisView(text).bodies).toEqual({
      on: body('H', 'a', 'b', 'c', 'd', 'T'),
      'curation-off': body('H', 'c', 'T'),
      'compliance-off': body('H', 'a', 'T'),
      'both-off': body('H', 'T'),
    });
  });
});

describe('parity over generated three-axis bodies', () => {
  type Axis = Exclude<VariantAxis, 'design'>;
  type State = Readonly<Record<VariantAxis, 'on' | 'off'>>;
  const MARKERS: Readonly<Record<Axis, readonly [string, string, string]>> = {
    curation: [ON, OFF, END],
    compliance: [CON, COFF, CEND],
    tdd: [TON, TOFF, TEND],
  };
  const AXES: readonly Axis[] = ['curation', 'compliance', 'tdd'];
  /** The arm each axis keeps in each variant, written out by hand: the oracle never reads the module's table. */
  const STATES: Readonly<Record<VariantKey, State>> = {
    on: { curation: 'on', compliance: 'on', tdd: 'on', design: 'on' },
    'curation-off': { curation: 'off', compliance: 'on', tdd: 'on', design: 'on' },
    'compliance-off': { curation: 'on', compliance: 'off', tdd: 'on', design: 'on' },
    'both-off': { curation: 'off', compliance: 'off', tdd: 'on', design: 'on' },
    'tdd-off': { curation: 'on', compliance: 'on', tdd: 'off', design: 'on' },
    'curation-tdd-off': { curation: 'off', compliance: 'on', tdd: 'off', design: 'on' },
    'compliance-tdd-off': { curation: 'on', compliance: 'off', tdd: 'off', design: 'on' },
    'curation-compliance-tdd-off': { curation: 'off', compliance: 'off', tdd: 'off', design: 'on' },
    'design-off': { curation: 'on', compliance: 'on', tdd: 'on', design: 'off' },
    'curation-design-off': { curation: 'off', compliance: 'on', tdd: 'on', design: 'off' },
    'compliance-design-off': { curation: 'on', compliance: 'off', tdd: 'on', design: 'off' },
    'curation-compliance-design-off': { curation: 'off', compliance: 'off', tdd: 'on', design: 'off' },
    'tdd-design-off': { curation: 'on', compliance: 'on', tdd: 'off', design: 'off' },
    'curation-tdd-design-off': { curation: 'off', compliance: 'on', tdd: 'off', design: 'off' },
    'compliance-tdd-design-off': { curation: 'on', compliance: 'off', tdd: 'off', design: 'off' },
    'curation-compliance-tdd-design-off': { curation: 'off', compliance: 'off', tdd: 'off', design: 'off' },
  };

  function lcg(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  /** A generated piece: its source lines, and the lines each variant keeps, from an oracle that never reads the markers. */
  interface Piece {
    readonly lines: readonly string[];
    readonly kept: (state: State) => readonly string[];
  }

  function arm(axis: Axis, id: string, withElse: boolean, onSide: boolean): Piece {
    const [on, off, end] = MARKERS[axis];
    const onText = `${axis}-on ${id}`;
    const offText = `${axis}-off ${id}`;
    if (onSide && withElse) {
      return { lines: [on, onText, off, offText, end], kept: s => (s[axis] === 'on' ? [onText] : [offText]) };
    }
    if (onSide) {
      return { lines: [on, onText, end], kept: s => (s[axis] === 'on' ? [onText] : []) };
    }
    return { lines: [off, offText, end], kept: s => (s[axis] === 'off' ? [offText] : []) };
  }

  /**
   * Where an outer arm holds its inner arm of the other axis: in the on part alone, in the on part
   * beside an else, in the else beside an on part, or in the only part of an arm that has no on part.
   */
  const NESTED_SHAPES = ['on', 'on-with-else', 'else', 'off-only'] as const;
  type NestedShape = (typeof NESTED_SHAPES)[number];

  /** An outer arm of `axis` that holds an inner arm of the other axis, placed as `shape` says. */
  function nestedArm(axis: Axis, id: string, shape: NestedShape, next: () => number): Piece {
    const others = AXES.filter(candidate => candidate !== axis);
    const other = others[Math.floor(next() * others.length)];
    const [on, off, end] = MARKERS[axis];
    const head = `head ${id}`;
    const tail = `tail ${id}`;
    const side = `side ${id}`;
    const inner = arm(other, `${id}.in`, next() < 0.5, next() < 0.7);
    const holder = [head, ...inner.lines, tail];
    const holderKept = (st: State): readonly string[] => [head, ...inner.kept(st), tail];
    switch (shape) {
      case 'on':
        return { lines: [on, ...holder, end], kept: st => (st[axis] === 'on' ? holderKept(st) : []) };
      case 'on-with-else':
        return { lines: [on, ...holder, off, side, end], kept: st => (st[axis] === 'on' ? holderKept(st) : [side]) };
      case 'else':
        return { lines: [on, side, off, ...holder, end], kept: st => (st[axis] === 'on' ? [side] : holderKept(st)) };
      case 'off-only':
        return { lines: [off, ...holder, end], kept: st => (st[axis] === 'off' ? holderKept(st) : []) };
      default: {
        const unreachable: never = shape;
        throw new Error(`unknown nested shape ${String(unreachable)}`);
      }
    }
  }

  const MAX_CASES = 200;
  const MAX_SEGMENTS = 8;

  it('every variant is the body with the arms it matches kept, nested or not', () => {
    let nested = 0;
    const reached: Record<NestedShape, number> = { on: 0, 'on-with-else': 0, else: 0, 'off-only': 0 };
    const axisReached: Record<Axis, number> = { curation: 0, compliance: 0, tdd: 0 };
    for (let seed = 1; seed <= MAX_CASES; seed++) {
      const next = lcg(seed);
      const pieces: Piece[] = [];
      const segments = 1 + Math.floor(next() * MAX_SEGMENTS);
      for (let s = 0; s < segments; s++) {
        const id = `${seed}.${s}`;
        const axis = AXES[Math.floor(next() * AXES.length)];
        const kind = next();
        if (kind >= 0.3) axisReached[axis]++;
        if (kind < 0.3) {
          const plain = `plain ${id}`;
          pieces.push({ lines: [plain], kept: () => [plain] });
        } else if (kind < 0.7) {
          pieces.push(arm(axis, id, next() < 0.5, next() < 0.7));
        } else {
          const shape = NESTED_SHAPES[Math.floor(next() * NESTED_SHAPES.length)];
          nested++;
          reached[shape]++;
          pieces.push(nestedArm(axis, id, shape, next));
        }
      }
      const got = splitBoth(`${pieces.flatMap(p => p.lines).join('\n')}\n`);
      for (const key of VARIANT_KEYS) {
        const want = pieces.flatMap(p => p.kept(STATES[key]));
        expect(got.bodies[key], `seed ${seed}, ${key}`).toBe(`${want.join('\n')}${want.length > 0 ? '\n' : ''}`);
      }
    }
    expect(nested, 'no generated body nested one axis in the other').toBeGreaterThan(MAX_CASES / 4);
    for (const shape of NESTED_SHAPES) {
      expect(reached[shape], `no generated body nested an inner arm in the ${shape} shape`).toBeGreaterThan(0);
    }
    for (const axis of AXES) expect(axisReached[axis], `no generated body carried a ${axis} arm`).toBeGreaterThan(MAX_CASES / 4);
  });

  it('three arms nest one inside another, each axis in each place, and every variant keeps the arms it matches', () => {
    const text = body('H', ON, 'c1', CON, 'p1', TON, 't-on', TOFF, 't-off', TEND, 'p2', CEND, 'c2', END, 'T');
    const { bodies } = splitBoth(text);
    for (const key of VARIANT_KEYS) {
      const state = STATES[key];
      const want = ['H'];
      if (state.curation === 'on') {
        want.push('c1');
        if (state.compliance === 'on') want.push('p1', state.tdd === 'on' ? 't-on' : 't-off', 'p2');
        want.push('c2');
      }
      want.push('T');
      expect(bodies[key], key).toBe(body(...want));
    }
  });
});

describe('describeVariantSplitError', () => {
  const ONE_OF_EACH: Readonly<Record<VariantSplitError['kind'], VariantSplitError>> = {
    'nested-arm': { kind: 'nested-arm', axis: 'compliance', line: 7, arm: 'on', openedAt: 3 },
    'interleaved-arm': {
      kind: 'interleaved-arm', axis: 'curation', marker: 'end', line: 8, openedAt: 2, innerAxis: 'compliance', innerOpenedAt: 4,
    },
    'design-off-arm': { kind: 'design-off-arm', axis: 'design', line: 1 },
    'repeated-off': { kind: 'repeated-off', axis: 'compliance', line: 9, openedAt: 5 },
    'unopened-end': { kind: 'unopened-end', axis: 'compliance', line: 11 },
    'unclosed-arm': { kind: 'unclosed-arm', axis: 'compliance', arm: 'off', openedAt: 13 },
    'empty-arm': { kind: 'empty-arm', axis: 'compliance', arm: 'on', openedAt: 15, closedAt: 16 },
    'stray-marker': { kind: 'stray-marker', axis: 'compliance', line: 17, text: 'x <!-- compliance:on -->' },
    'legacy-marker': { kind: 'legacy-marker', line: 19, text: '<!-- learning:on -->' },
  };

  it('names the line of every refusal kind, one sentence each', () => {
    for (const [kind, error] of Object.entries(ONE_OF_EACH)) {
      const text = describeVariantSplitError(error);
      expect(text, kind).toMatch(/\b(line|lines) \d+|opened at line \d+/);
      expect(text.includes('\n'), `${kind}: one line`).toBe(false);
      expect(text, kind).not.toMatch(/unhandled/);
    }
  });

  it('names the axis of every refusal that has one, so a compliance fault is not reported as a curation fault', () => {
    for (const [kind, error] of Object.entries(ONE_OF_EACH)) {
      if (kind === 'legacy-marker' || kind === 'interleaved-arm') continue;
      const axis = kind === 'design-off-arm' ? 'design' : 'compliance';
      const text = describeVariantSplitError(error);
      expect(text, kind).toContain(axis);
      expect(text, kind).not.toMatch(/curation/);
    }
  });

  it('an interleaving names both arms and both lines', () => {
    const text = describeVariantSplitError(ONE_OF_EACH['interleaved-arm']);
    expect(text).toContain('line 8');
    expect(text).toContain('line 2');
    expect(text).toContain('line 4');
    expect(text).toContain('curation:end');
    expect(text).toContain('compliance');
  });

  it('every kind the splitter can return has a row above (the table is the union)', () => {
    const produced = new Set<string>([
      refusal(body(ON, ON)).kind,
      refusal(body(ON, 'x', CON, 'y', END, 'z', CEND)).kind,
      refusal(body(ON, 'x', OFF, 'y', OFF, END)).kind,
      refusal(body('<!-- design:off -->')).kind,
      refusal(body(END)).kind,
      refusal(body(ON, 'x')).kind,
      refusal(body(ON, END)).kind,
      refusal(body(`x ${ON}`)).kind,
      refusal(body('<!-- learning:on -->')).kind,
    ]);
    expect([...produced].sort()).toEqual(Object.keys(ONE_OF_EACH).sort());
  });
});

describe('containsCurationMarker', () => {
  it('sees a valid marker, a malformed one and one embedded in prose', () => {
    expect(containsCurationMarker(`a\n${ON}\nb`)).toBe(true);
    expect(containsCurationMarker('<!--curation:end-->')).toBe(true);
    expect(containsCurationMarker('see <!-- Curation : off --> here')).toBe(true);
  });

  it('is false for text that only mentions curation', () => {
    expect(containsCurationMarker('curation:on is a settings field\n<!-- an ordinary comment -->')).toBe(false);
    expect(containsCurationMarker('')).toBe(false);
  });

  it('also sees the retired spelling, in any spacing or case', () => {
    expect(containsCurationMarker('<!-- learning:on -->')).toBe(true);
    expect(containsCurationMarker('<!--learning:end-->')).toBe(true);
    expect(containsCurationMarker('see <!-- LEARNING : off --> here')).toBe(true);
    expect(containsCurationMarker('learning:on is only a word here')).toBe(false);
  });
});

describe('containsComplianceMarker and containsVariantMarker', () => {
  it('containsComplianceMarker sees a valid marker, a malformed one and one embedded in prose', () => {
    expect(containsComplianceMarker(`a\n${CON}\nb`)).toBe(true);
    expect(containsComplianceMarker('<!--compliance:end-->')).toBe(true);
    expect(containsComplianceMarker('see <!-- Compliance : off --> here')).toBe(true);
  });

  it('containsComplianceMarker is false for text that only mentions compliance, and for a curation marker', () => {
    expect(containsComplianceMarker('compliance:on is a settings field\n<!-- an ordinary comment -->')).toBe(false);
    expect(containsComplianceMarker(`${ON}\ntext\n${END}`)).toBe(false);
    expect(containsComplianceMarker('<!-- learning:on -->')).toBe(false);
    expect(containsComplianceMarker('')).toBe(false);
  });

  it('containsCurationMarker keeps ignoring the compliance axis', () => {
    expect(containsCurationMarker(`${CON}\ntext\n${CEND}`)).toBe(false);
  });

  it('containsTddMarker sees a valid marker, a malformed one and one embedded in prose, and no other axis', () => {
    expect(containsTddMarker(`a\n${TON}\nb`)).toBe(true);
    expect(containsTddMarker('<!--tdd:end-->')).toBe(true);
    expect(containsTddMarker('see <!-- Tdd : off --> here')).toBe(true);
    expect(containsTddMarker('tdd:on is a settings field\n<!-- an ordinary comment -->')).toBe(false);
    expect(containsTddMarker(`${ON}\ntext\n${END}\n${CON}\ntext\n${CEND}`)).toBe(false);
    expect(containsTddMarker('<!-- learning:on -->')).toBe(false);
    expect(containsTddMarker('')).toBe(false);
  });

  it('the curation and compliance checks ignore a tdd marker', () => {
    expect(containsCurationMarker(`${TON}\ntext\n${TEND}`)).toBe(false);
    expect(containsComplianceMarker(`${TON}\ntext\n${TEND}`)).toBe(false);
  });

  it('containsVariantMarker is the union of all four axes and the retired spelling', () => {
    expect(containsVariantMarker(ON)).toBe(true);
    expect(containsVariantMarker(CEND)).toBe(true);
    expect(containsVariantMarker(TOFF)).toBe(true);
    expect(containsVariantMarker('<!-- design:on -->')).toBe(true);
    expect(containsVariantMarker('<!-- learning:on -->')).toBe(true);
    expect(containsVariantMarker('curation:on and compliance:on and tdd:on are only words here')).toBe(false);
    expect(containsVariantMarker('')).toBe(false);
  });
});

describe('where each off variant lands (TP-6)', () => {
  const OFF_KEYS: readonly OffVariantKey[] = [
    'curation-off', 'compliance-off', 'both-off',
    'tdd-off', 'curation-tdd-off', 'compliance-tdd-off', 'curation-compliance-tdd-off',
    'design-off', 'curation-design-off', 'compliance-design-off', 'curation-compliance-design-off',
    'tdd-design-off', 'curation-tdd-design-off', 'compliance-tdd-design-off', 'curation-compliance-tdd-design-off',
  ];
  /** The tree of each off key, spelled out: the four older trees keep the names they always had. */
  const DIR_OF: Readonly<Record<OffVariantKey, string>> = {
    'curation-off': 'dist/curation-off',
    'compliance-off': 'dist/compliance-off',
    'both-off': 'dist/curation-compliance-off',
    'tdd-off': 'dist/tdd-off',
    'curation-tdd-off': 'dist/curation-tdd-off',
    'compliance-tdd-off': 'dist/compliance-tdd-off',
    'curation-compliance-tdd-off': 'dist/curation-compliance-tdd-off',
    'design-off': 'dist/design-off',
    'curation-design-off': 'dist/curation-design-off',
    'compliance-design-off': 'dist/compliance-design-off',
    'curation-compliance-design-off': 'dist/curation-compliance-design-off',
    'tdd-design-off': 'dist/tdd-design-off',
    'curation-tdd-design-off': 'dist/curation-tdd-design-off',
    'compliance-tdd-design-off': 'dist/compliance-tdd-design-off',
    'curation-compliance-tdd-design-off': 'dist/curation-compliance-tdd-design-off',
  };

  it('variantOffRelPath puts a variant beside its kind under the tree of its key', () => {
    expect(variantOffRelPath('curation-off', 'commands', 'implement.md')).toBe('dist/curation-off/commands/implement.md');
    expect(variantOffRelPath('compliance-off', 'commands', 'implement.md')).toBe('dist/compliance-off/commands/implement.md');
    expect(variantOffRelPath('both-off', 'agents', 'code.md')).toBe('dist/curation-compliance-off/agents/code.md');
    expect(variantOffRelPath('tdd-off', 'agents', 'code.md')).toBe('dist/tdd-off/agents/code.md');
    expect(variantOffRelPath('curation-compliance-tdd-off', 'commands', 'implement.md')).toBe(
      'dist/curation-compliance-tdd-off/commands/implement.md',
    );
  });

  it('every off key has its own tree and the key set is every variant key but on', () => {
    expect([...OFF_KEYS].sort()).toEqual(VARIANT_KEYS.filter(key => key !== 'on').sort());
    expect([...OFF_VARIANT_KEYS]).toEqual([...OFF_KEYS]);
    const paths = OFF_KEYS.map(key => variantOffRelPath(key, 'agents', 'x.md'));
    expect(new Set(paths).size).toBe(OFF_KEYS.length);
    for (const key of OFF_KEYS) expect(variantOffRelPath(key, 'agents', 'x.md')).toBe(`${DIR_OF[key]}/agents/x.md`);
  });

  it('the tree constants and the table agree with the spelled-out trees', () => {
    expect(OFF_OUTPUT_DIRS).toEqual(DIR_OF);
    expect([TDD_OFF_OUTPUT_DIR, CURATION_TDD_OFF_OUTPUT_DIR, COMPLIANCE_TDD_OFF_OUTPUT_DIR, CURATION_COMPLIANCE_TDD_OFF_OUTPUT_DIR]).toEqual([
      'dist/tdd-off', 'dist/curation-tdd-off', 'dist/compliance-tdd-off', 'dist/curation-compliance-tdd-off',
    ]);
  });
});

describe('the variant table (TP-6)', () => {
  it('has one row per combination of axes, each key naming exactly the axes it turns off', () => {
    const seen = new Set<string>();
    for (const key of VARIANT_KEYS) {
      const off = offAxesOf(key);
      seen.add(off.join('+'));
      for (const axis of VARIANT_AXES) expect(variantArm(key, axis), `${key} ${axis}`).toBe(off.includes(axis) ? 'off' : 'on');
    }
    expect(seen.size).toBe(2 ** VARIANT_AXES.length);
    expect(offAxesOf('on')).toEqual([]);
    expect(offAxesOf('curation-compliance-tdd-off')).toEqual(['curation', 'compliance', 'tdd']);
  });

  it('selects the exact design-off variant when the machine is off and the host has an arm', () => {
    expect(machineVariantKey(
      { curation: false, compliance: false, tdd: false, design: false },
      { curation: true, compliance: true, tdd: true, design: true },
    )).toBe('curation-compliance-tdd-design-off');
  });

  it('refuses a design off arm', () => {
    const result = splitVariants('<!-- design:off -->\nOff text.\n<!-- design:end -->\n');
    expect(result).toMatchObject({ ok: false, error: { kind: 'design-off-arm', axis: 'design', line: 1 } });
  });

  it('every key that turns tdd off spells tdd-off, and no key that keeps tdd on does', () => {
    for (const key of VARIANT_KEYS) expect(key.includes('tdd'), key).toBe(variantArm(key, 'tdd') === 'off');
  });
});

describe('emittedVariantKeys (TP-6)', () => {
  it.each([
    [false, false, false, ['on']],
    [true, false, false, ['on', 'curation-off']],
    [false, true, false, ['on', 'compliance-off']],
    [true, true, false, ['on', 'curation-off', 'compliance-off', 'both-off']],
    [false, false, true, ['on', 'tdd-off']],
    [true, false, true, ['on', 'curation-off', 'tdd-off', 'curation-tdd-off']],
    [false, true, true, ['on', 'compliance-off', 'tdd-off', 'compliance-tdd-off']],
    [
      true, true, true,
      ['on', 'curation-off', 'compliance-off', 'both-off', 'tdd-off', 'curation-tdd-off', 'compliance-tdd-off', 'curation-compliance-tdd-off'],
    ],
  ] as const)('curation arm %s, compliance arm %s, tdd arm %s: writes %j', (curation, compliance, tdd, expected) => {
    expect(emittedVariantKeys({ curation, compliance, tdd, design: false })).toEqual(expected);
  });

  it('is a subset of the variant keys, with on first and no key twice, for every arm set', () => {
    for (const arms of ARM_SETS) {
      const keys = emittedVariantKeys(arms);
      expect(keys[0]).toBe('on');
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(VARIANT_KEYS).toContain(key);
    }
  });

  it('writes a key only when every axis it turns off has an arm, and writes every such key', () => {
    for (const arms of ARM_SETS) {
      const want = VARIANT_KEYS.filter(key => offAxesOf(key).every(axis => arms[axis]));
      expect(emittedVariantKeys(arms), JSON.stringify(arms)).toEqual(want);
    }
  });

  it('a body with no arms gets the one variant, and a tdd-only body never gets a curation or compliance tree', () => {
    expect(emittedVariantKeys({ curation: false, compliance: false, tdd: false, design: false })).toEqual(['on']);
    for (const key of emittedVariantKeys({ curation: false, compliance: false, tdd: true, design: false })) {
      expect(offAxesOf(key).every(axis => axis === 'tdd'), key).toBe(true);
    }
  });
});

describe('renderVariantManifest (TP-6)', () => {
  const host = (
    kind: 'commands' | 'agents',
    name: string,
    curation: boolean,
    compliance: boolean,
    tdd = false,
  ): VariantManifestHost => ({
    kind,
    name,
    axes: { curation, compliance, tdd, design: false },
  });

  function render(hosts: readonly VariantManifestHost[]): string {
    const result = renderVariantManifest(hosts);
    if (!result.ok) throw new Error(`expected a manifest, got ${JSON.stringify(result.error)}`);
    return result.value;
  }

  it('lives beside the variant trees and starts at version 1', () => {
    expect(VARIANT_MANIFEST_REL_PATH).toBe('dist/variant-axes.json');
    expect(VARIANT_MANIFEST_VERSION).toBe(1);
  });

  it('renders the exact bytes: version, then each host as <kind>/<name> with every axis, sorted', () => {
    const text = render([
      host('commands', 'implement', true, false),
      host('agents', 'git', false, false),
      host('agents', 'code', true, true, true),
    ]);
    expect(text).toBe(
      [
        '{',
        '  "version": 1,',
        '  "hosts": {',
        '    "agents/code": {',
        '      "curation": true,',
        '      "compliance": true,',
        '      "tdd": true,',
        '      "design": false',
        '    },',
        '    "agents/git": {',
        '      "curation": false,',
        '      "compliance": false,',
        '      "tdd": false,',
        '      "design": false',
        '    },',
        '    "commands/implement": {',
        '      "curation": true,',
        '      "compliance": false,',
        '      "tdd": false,',
        '      "design": false',
        '    }',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('is the same bytes whatever order the hosts arrive in, and parses to the same data', () => {
    const hosts = [host('commands', 'b', true, false), host('agents', 'a', false, true), host('commands', 'a', false, false)];
    const forward = render(hosts);
    expect(render([...hosts].reverse())).toBe(forward);
    expect(render([hosts[1], hosts[2], hosts[0]])).toBe(forward);
    const parsed = JSON.parse(forward) as { version: number; hosts: Record<string, Record<VariantAxis, boolean>> };
    expect(parsed.version).toBe(VARIANT_MANIFEST_VERSION);
    expect(Object.keys(parsed.hosts)).toEqual(['agents/a', 'commands/a', 'commands/b']);
    expect(parsed.hosts['agents/a']).toEqual({ curation: false, compliance: true, tdd: false, design: false });
  });

  it('sorts by code unit, not by locale: an uppercase name comes before a lowercase one, a dash before a letter', () => {
    const text = render([host('commands', 'a-b', false, false), host('commands', 'ab', false, false), host('commands', 'Z', false, false)]);
    expect(Object.keys((JSON.parse(text) as { hosts: object }).hosts)).toEqual(['commands/Z', 'commands/a-b', 'commands/ab']);
  });

  it('writes the axes in a fixed order whatever order the input object lists them', () => {
    const swapped: VariantManifestHost = { kind: 'agents', name: 'x', axes: { tdd: true, design: false, compliance: true, curation: false } };
    const text = render([swapped]);
    expect(text.indexOf('"curation"')).toBeLessThan(text.indexOf('"compliance"'));
    expect(text.indexOf('"compliance"')).toBeLessThan(text.indexOf('"tdd"'));
  });

  it('an empty roster renders an empty host map and ends in a newline', () => {
    expect(render([])).toBe('{\n  "version": 1,\n  "hosts": {}\n}\n');
  });

  it('known-bad probe: the same kind and name twice is refused, naming the host', () => {
    const result = renderVariantManifest([host('commands', 'dup', true, false), host('commands', 'dup', false, false)]);
    expect(result).toEqual({ ok: false, error: { kind: 'duplicate-host', host: 'commands/dup' } });
    if (!result.ok) expect(describeVariantManifestError(result.error)).toContain('commands/dup');
  });

  it('the same name under two kinds is two hosts, not a duplicate', () => {
    const text = render([host('commands', 'debug', true, false), host('agents', 'debug', true, false)]);
    expect(Object.keys((JSON.parse(text) as { hosts: object }).hosts)).toEqual(['agents/debug', 'commands/debug']);
  });
});

describe('parseVariantManifest (TP-9)', () => {
  const manifest = (hosts: unknown, version: unknown = 1): string => JSON.stringify({ version, hosts });
  const axes = (curation: boolean, compliance: boolean, tdd = false) => ({ curation, compliance, tdd, design: false });

  function parse(text: string): readonly VariantManifestHost[] {
    const result = parseVariantManifest(text);
    if (!result.ok) throw new Error(`expected a parse, got ${JSON.stringify(result.error)}`);
    return result.value;
  }

  function refusal(text: string) {
    const result = parseVariantManifest(text);
    if (result.ok) throw new Error('expected a refusal');
    return result.error;
  }

  it('reads back what renderVariantManifest wrote, host for host', () => {
    const hosts: VariantManifestHost[] = [
      { kind: 'agents', name: 'code', axes: axes(true, true, true) },
      { kind: 'agents', name: 'git', axes: axes(false, false) },
      { kind: 'commands', name: 'debug', axes: axes(false, false, true) },
      { kind: 'commands', name: 'implement', axes: axes(true, false) },
    ];
    const rendered = renderVariantManifest(hosts);
    if (!rendered.ok) throw new Error('render failed');
    expect(parse(rendered.value)).toEqual(hosts);
  });

  it('a host written before the tdd axis existed has no tdd arm: an absent tdd reads as false', () => {
    const text = manifest({ 'agents/code': { curation: true, compliance: true } });
    expect(parse(text)).toEqual([{ kind: 'agents', name: 'code', axes: { curation: true, compliance: true, tdd: false, design: false } }]);
  });

  it('the two older axes stay required, and a tdd that is present must be a boolean', () => {
    expect(ORIGINAL_AXES).toEqual(['curation', 'compliance']);
    expect(refusal(manifest({ 'agents/code': { curation: true, tdd: true } }))).toEqual({ kind: 'bad-host-axes', host: 'agents/code' });
    expect(refusal(manifest({ 'agents/code': { curation: true, compliance: true, tdd: 'true' } }))).toEqual({
      kind: 'bad-host-axes', host: 'agents/code',
    });
    expect(refusal(manifest({ 'agents/code': { curation: true, compliance: true, tdd: null } }))).toEqual({
      kind: 'bad-host-axes', host: 'agents/code',
    });
  });

  it('an empty host map is a valid manifest with no hosts', () => {
    expect(parse(manifest({}))).toEqual([]);
  });

  it.each([
    ['text that is not JSON', 'not json {', 'not-json'],
    ['an empty file', '', 'not-json'],
    ['a JSON array', '[]', 'not-an-object'],
    ['JSON null', 'null', 'not-an-object'],
    ['a JSON string', '"x"', 'not-an-object'],
    ['a version other than 1', manifest({}, 2), 'unsupported-version'],
    ['a version spelled as text', manifest({}, '1'), 'unsupported-version'],
    ['no version', JSON.stringify({ hosts: {} }), 'unsupported-version'],
    ['no host map', JSON.stringify({ version: 1 }), 'bad-hosts'],
    ['a host list in place of the map', manifest([]), 'bad-hosts'],
    ['a null host map', manifest(null), 'bad-hosts'],
  ] as const)('known-bad probe: %s is refused as %s', (_label, text, kind) => {
    expect(refusal(text).kind).toBe(kind);
  });

  it.each([
    ['a key with no kind', 'implement'],
    ['an unknown kind', 'skills/implement'],
    ['a path that climbs out of the tree', 'agents/../../x'],
    ['a name with a slash', 'agents/a/b'],
    ['an upper-case name', 'agents/Code'],
    ['an empty name', 'agents/'],
    ['a name that starts with a dot', 'agents/.hidden'],
    ['a name over 64 characters', `agents/${'a'.repeat(65)}`],
    ['the prototype key', '__proto__'],
  ])('known-bad probe: %s is refused as a bad host key', (_label, key) => {
    const text = `{"version":1,"hosts":{${JSON.stringify(key)}:{"curation":true,"compliance":true}}}`;
    expect(refusal(text)).toEqual({ kind: 'bad-host-key', key });
  });

  it.each([
    ['axes that are not an object', 'true'],
    ['an array of axes', '[true,true]'],
    ['no compliance axis', '{"curation":true}'],
    ['no curation axis', '{"compliance":true}'],
    ['an axis that is text', '{"curation":"true","compliance":true}'],
    ['an axis that is a number', '{"curation":true,"compliance":1}'],
  ])('known-bad probe: %s is refused as bad host axes', (_label, value) => {
    const text = `{"version":1,"hosts":{"agents/code":${value}}}`;
    expect(refusal(text)).toEqual({ kind: 'bad-host-axes', host: 'agents/code' });
  });

  it('refuses a manifest that names more hosts than the bound, without reading them', () => {
    const hosts: Record<string, unknown> = {};
    for (let i = 0; i <= MAX_VARIANT_MANIFEST_HOSTS; i++) hosts[`commands/h${i}`] = axes(false, false);
    expect(refusal(manifest(hosts))).toEqual({ kind: 'too-many-hosts', count: MAX_VARIANT_MANIFEST_HOSTS + 1 });
  });

  it('accepts a manifest exactly at the bound', () => {
    const hosts: Record<string, unknown> = {};
    for (let i = 0; i < MAX_VARIANT_MANIFEST_HOSTS; i++) hosts[`commands/h${i}`] = axes(false, false);
    expect(parse(manifest(hosts))).toHaveLength(MAX_VARIANT_MANIFEST_HOSTS);
  });

  it('describes every refusal in one line that names what to fix', () => {
    const errors = [
      refusal('nope'),
      refusal('[]'),
      refusal(manifest({}, 9)),
      refusal(JSON.stringify({ version: 1 })),
      refusal(manifest({ 'x/y': axes(true, true) })),
      refusal(manifest({ 'agents/a': 1 })),
      { kind: 'too-many-hosts', count: 5000 } as const,
    ];
    for (const error of errors) {
      const text = describeVariantManifestParseError(error);
      expect(text, error.kind).not.toContain('\n');
      expect(text.length, error.kind).toBeGreaterThan(10);
    }
    expect(describeVariantManifestParseError({ kind: 'bad-host-key', key: 'x/y' })).toContain('x/y');
    expect(describeVariantManifestParseError({ kind: 'bad-host-axes', host: 'agents/a' })).toContain('agents/a');
    expect(describeVariantManifestParseError({ kind: 'bad-host-axes', host: 'agents/a' })).toContain('tdd');
  });
});

describe('machineVariantKey (TP-10)', () => {
  const sw = (curation: boolean, compliance: boolean, tdd = true): VariantSwitches => ({ curation, compliance, tdd, design: false });
  const arms = (curation: boolean, compliance: boolean, tdd = false): Record<VariantAxis, boolean> => ({ curation, compliance, tdd, design: false });

  it.each([
    // [machine curation, machine compliance, host curation arm, host compliance arm, key]
    [true, true, true, true, 'on'],
    [false, true, true, true, 'curation-off'],
    [false, true, false, true, 'on'],
    [true, false, true, true, 'compliance-off'],
    [true, false, true, false, 'on'],
    [false, false, true, true, 'both-off'],
    [false, false, true, false, 'curation-off'],
    [false, false, false, true, 'compliance-off'],
    [false, false, false, false, 'on'],
  ] as const)('tdd on, machine curation %s compliance %s, host arms %s/%s: %s', (mc, mp, hc, hp, key) => {
    expect(machineVariantKey(sw(mc, mp), arms(hc, hp))).toBe(key);
    expect(machineVariantKey(sw(mc, mp), arms(hc, hp, true))).toBe(key);
  });

  /** The variant for each off set: c curation, p compliance, t tdd, d design. */
  const KEY_OF_OFF_SET: Readonly<Record<string, VariantKey>> = {
    '': 'on',
    c: 'curation-off',
    p: 'compliance-off',
    cp: 'both-off',
    t: 'tdd-off',
    ct: 'curation-tdd-off',
    pt: 'compliance-tdd-off',
    cpt: 'curation-compliance-tdd-off',
    d: 'design-off',
    cd: 'curation-design-off',
    pd: 'compliance-design-off',
    cpd: 'curation-compliance-design-off',
    td: 'tdd-design-off',
    ctd: 'curation-tdd-design-off',
    ptd: 'compliance-tdd-design-off',
    cptd: 'curation-compliance-tdd-design-off',
  };

  /** The oracle: an axis is off for a host only when the machine has it off and the host has an arm on it. */
  function oracle(machine: VariantSwitches, hasArms: Readonly<Record<VariantAxis, boolean>>): VariantKey {
    const letters = [
      !machine.curation && hasArms.curation ? 'c' : '',
      !machine.compliance && hasArms.compliance ? 'p' : '',
      !machine.tdd && hasArms.tdd ? 't' : '',
      !machine.design && hasArms.design ? 'd' : '',
    ].join('');
    return KEY_OF_OFF_SET[letters];
  }

  it('answers every machine state for every arm set, as the hand-written oracle does', () => {
    let cases = 0;
    for (const machine of MACHINE_STATES) {
      for (const hasArms of ARM_SETS) {
        expect(machineVariantKey(machine, hasArms), `${JSON.stringify(machine)} / ${JSON.stringify(hasArms)}`).toBe(oracle(machine, hasArms));
        cases++;
      }
    }
    expect(cases).toBe(256);
    expect(new Set(MACHINE_STATES.flatMap(machine => ARM_SETS.map(hasArms => oracle(machine, hasArms)))).size).toBe(VARIANT_KEYS.length);
  });

  it('is always a variant the build writes for that host', () => {
    for (const machine of MACHINE_STATES) {
      for (const hasArms of ARM_SETS) {
        expect(emittedVariantKeys(hasArms)).toContain(machineVariantKey(machine, hasArms));
      }
    }
    expect(machineVariantKey(ALL_SWITCHES_ON, arms(true, true, true))).toBe('on');
  });

  it('is the first file the installer would find: the first consulted key the host has a file for', () => {
    for (const machine of MACHINE_STATES) {
      for (const hasArms of ARM_SETS) {
        const emitted = emittedVariantKeys(hasArms);
        const firstFound = consultedOffKeys(machine).find(key => emitted.includes(key)) ?? 'on';
        expect(machineVariantKey(machine, hasArms), `${JSON.stringify(machine)} / ${JSON.stringify(hasArms)}`).toBe(firstFound);
      }
    }
  });

  it('known-bad probe: an axis the machine has off but the host has no arm on does not pick a variant', () => {
    expect(machineVariantKey(sw(true, true, false), arms(true, true, false))).toBe('on');
    expect(machineVariantKey(sw(true, true, false), arms(true, true, true))).toBe('tdd-off');
  });
});

describe('consultedOffKeys (TP-6)', () => {
  it('is empty when every switch is on', () => {
    expect(consultedOffKeys(ALL_SWITCHES_ON)).toEqual([]);
  });

  it.each([
    [{ curation: true, compliance: true, tdd: true, design: false }, ['design-off']],
    [{ curation: false, compliance: true, tdd: true, design: false }, ['curation-design-off', 'curation-off', 'design-off']],
    [{ curation: false, compliance: true, tdd: true, design: true }, ['curation-off']],
    [{ curation: true, compliance: false, tdd: true, design: true }, ['compliance-off']],
    [{ curation: true, compliance: true, tdd: false, design: true }, ['tdd-off']],
    [{ curation: false, compliance: false, tdd: true, design: true }, ['both-off', 'curation-off', 'compliance-off']],
    [{ curation: false, compliance: true, tdd: false, design: true }, ['curation-tdd-off', 'curation-off', 'tdd-off']],
    [{ curation: true, compliance: false, tdd: false, design: true }, ['compliance-tdd-off', 'compliance-off', 'tdd-off']],
    [
      { curation: false, compliance: false, tdd: false, design: true },
      ['curation-compliance-tdd-off', 'both-off', 'curation-tdd-off', 'compliance-tdd-off', 'curation-off', 'compliance-off', 'tdd-off'],
    ],
  ] as const)('machine %j reads %j, the key with the most axes off first', (machine, expected) => {
    expect(consultedOffKeys(machine)).toEqual(expected);
  });

  it('lists 2^n - 1 keys for n axes off, each at most once, none that turns an axis off the machine has on', () => {
    for (const machine of MACHINE_STATES) {
      const keys = consultedOffKeys(machine);
      const offCount = VARIANT_AXES.filter(axis => !machine[axis]).length;
      expect(keys.length).toBe(2 ** offCount - 1);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) expect(offAxesOf(key).every(axis => !machine[axis]), key).toBe(true);
      for (let i = 1; i < keys.length; i++) {
        expect(offAxesOf(keys[i - 1]).length, `${keys[i - 1]} before ${keys[i]}`).toBeGreaterThanOrEqual(offAxesOf(keys[i]).length);
      }
    }
  });
});

describe('the machine switches value', () => {
  it('machineSwitches reads each axis from the machine features, compliance from its enabled flag', () => {
    expect(machineSwitches({ curation: false, compliance: { enabled: true }, tdd: false, design: true })).toEqual({
      curation: false, compliance: true, tdd: false, design: true,
    });
    expect(machineSwitches({ curation: true, compliance: { enabled: false }, tdd: true, design: true })).toEqual({
      curation: true, compliance: false, tdd: true, design: true,
    });
  });

  it('has one entry per axis, and ALL_SWITCHES_ON is every one of them on and cannot be changed', () => {
    expect(Object.keys(machineSwitches({ curation: true, compliance: { enabled: true }, tdd: true, design: true })).sort()).toEqual([...VARIANT_AXES].sort());
    expect(ALL_SWITCHES_ON).toEqual(perAxis(() => true));
    expect(Object.isFrozen(ALL_SWITCHES_ON)).toBe(true);
  });

  it('sameSwitches is true only when every axis agrees', () => {
    expect(sameSwitches(ALL_SWITCHES_ON, { ...ALL_SWITCHES_ON })).toBe(true);
    for (const axis of VARIANT_AXES) {
      expect(sameSwitches(ALL_SWITCHES_ON, { ...ALL_SWITCHES_ON, [axis]: false }), axis).toBe(false);
    }
  });
});

describe('requiredComplianceVariantFiles (TP-9, TP-10)', () => {
  const hosts: readonly VariantManifestHost[] = [
    { kind: 'agents', name: 'code', axes: { curation: true, compliance: true, tdd: false, design: false } },
    { kind: 'commands', name: 'implement', axes: { curation: false, compliance: true, tdd: false, design: false } },
    { kind: 'commands', name: 'debug', axes: { curation: true, compliance: false, tdd: false, design: false } },
    { kind: 'agents', name: 'git', axes: { curation: false, compliance: false, tdd: false, design: false } },
  ];
  const machine = (curation: boolean, compliance: boolean, tdd = true): VariantSwitches => ({ curation, compliance, tdd, design: false });

  it('compliance on needs no file', () => {
    expect(requiredComplianceVariantFiles(machine(true, true), hosts)).toEqual([]);
    expect(requiredComplianceVariantFiles(machine(false, true), hosts)).toEqual([]);
    expect(requiredComplianceVariantFiles(machine(false, true, false), hosts)).toEqual([]);
  });

  it('curation on, compliance off needs the compliance-off file of each compliance-armed host, and no other', () => {
    expect(requiredComplianceVariantFiles(machine(true, false), hosts)).toEqual([
      'dist/compliance-off/agents/code.md',
      'dist/compliance-off/commands/implement.md',
    ]);
  });

  it('both off needs the both-off file where the host carries both arms, and never the curation-off file', () => {
    const files = requiredComplianceVariantFiles(machine(false, false), hosts);
    expect(files).toEqual([
      'dist/curation-compliance-off/agents/code.md',
      'dist/compliance-off/commands/implement.md',
    ]);
    for (const file of files) expect(file).not.toContain('dist/curation-off/');
  });

  it('a roster with no compliance arm needs nothing on any machine', () => {
    const none = hosts.filter(h => !h.axes.compliance);
    for (const state of MACHINE_STATES) expect(requiredComplianceVariantFiles(state, none), JSON.stringify(state)).toEqual([]);
  });

  it('a host with no tdd arm needs the same file whether the machine has tdd on or off', () => {
    for (const curation of [true, false]) {
      expect(requiredComplianceVariantFiles(machine(curation, false, false), hosts)).toEqual(
        requiredComplianceVariantFiles(machine(curation, false, true), hosts),
      );
    }
  });

  it('a host with a tdd arm needs the tree of every axis the machine has off', () => {
    const armed: readonly VariantManifestHost[] = [
      { kind: 'agents', name: 'code', axes: { curation: true, compliance: true, tdd: true, design: false } },
      { kind: 'commands', name: 'implement', axes: { curation: false, compliance: true, tdd: true, design: false } },
    ];
    expect(requiredComplianceVariantFiles(machine(true, false, false), armed)).toEqual([
      'dist/compliance-tdd-off/agents/code.md',
      'dist/compliance-tdd-off/commands/implement.md',
    ]);
    expect(requiredComplianceVariantFiles(machine(false, false, false), armed)).toEqual([
      'dist/curation-compliance-tdd-off/agents/code.md',
      'dist/compliance-tdd-off/commands/implement.md',
    ]);
    expect(requiredComplianceVariantFiles(machine(true, false, true), armed)).toEqual([
      'dist/compliance-off/agents/code.md',
      'dist/compliance-off/commands/implement.md',
    ]);
  });
});

describe('where the curation-off variant lands', () => {
  it('the curation-off variant lands beside its kind under dist/curation-off', () => {
    expect(CURATION_OFF_OUTPUT_DIR).toBe('dist/curation-off');
    expect(variantOffRelPath('curation-off', 'commands', 'implement.md')).toBe('dist/curation-off/commands/implement.md');
    expect(variantOffRelPath('curation-off', 'agents', 'code.md')).toBe('dist/curation-off/agents/code.md');
  });

  it('the retired off tree is a different folder under dist, so the prune never touches the live one', () => {
    expect(LEGACY_OFF_OUTPUT_DIR).toBe('dist/learning-off');
    expect(LEGACY_OFF_OUTPUT_DIR).not.toBe(CURATION_OFF_OUTPUT_DIR);
    expect(CURATION_OFF_OUTPUT_DIR.startsWith(`${LEGACY_OFF_OUTPUT_DIR}/`)).toBe(false);
    expect(LEGACY_OFF_OUTPUT_DIR.startsWith(`${CURATION_OFF_OUTPUT_DIR}/`)).toBe(false);
  });

  it('the other off trees are named under dist, and no tree sits inside another', () => {
    expect(COMPLIANCE_OFF_OUTPUT_DIR).toBe('dist/compliance-off');
    expect(BOTH_OFF_OUTPUT_DIR).toBe('dist/curation-compliance-off');
    const trees = [
      ...Object.values(OFF_OUTPUT_DIRS),
      LEGACY_OFF_OUTPUT_DIR,
    ];
    expect(new Set(trees).size).toBe(trees.length);
    for (const tree of trees) {
      for (const other of trees) {
        if (tree !== other) expect(tree.startsWith(`${other}/`), `${tree} inside ${other}`).toBe(false);
      }
    }
  });
});

describe('parity over generated bodies', () => {
  /** A small deterministic generator, so a failure replays from its seed. */
  function lcg(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  const MAX_CASES = 200;
  const MAX_SEGMENTS = 8;

  it('the on variant is the body with every on arm kept and the off variant the body with every off arm kept', () => {
    let withArms = 0;
    for (let seed = 1; seed <= MAX_CASES; seed++) {
      const next = lcg(seed);
      const lines: string[] = [];
      const wantOn: string[] = [];
      const wantOff: string[] = [];
      const segments = 1 + Math.floor(next() * MAX_SEGMENTS);
      for (let s = 0; s < segments; s++) {
        const kind = next();
        const indent = next() < 0.3 ? '  ' : '';
        if (kind < 0.4) {
          const plain = `${indent}plain ${seed}.${s}`;
          lines.push(plain);
          wantOn.push(plain);
          wantOff.push(plain);
        } else if (kind < 0.6) {
          const onLine = `${indent}only-on ${seed}.${s}`;
          lines.push(`${indent}${ON}`, onLine, `${indent}${END}`);
          wantOn.push(onLine);
        } else if (kind < 0.8) {
          const offLine = `${indent}only-off ${seed}.${s}`;
          lines.push(`${indent}${OFF}`, offLine, `${indent}${END}`);
          wantOff.push(offLine);
        } else {
          const onLine = `${indent}if-on ${seed}.${s}`;
          const offLine = `${indent}else-off ${seed}.${s}`;
          lines.push(`${indent}${ON}`, onLine, `${indent}${OFF}`, offLine, `${indent}${END}`);
          wantOn.push(onLine);
          wantOff.push(offLine);
        }
      }
      const got = split(`${lines.join('\n')}\n`);
      expect(got.on, `seed ${seed}`).toBe(`${wantOn.join('\n')}${wantOn.length > 0 ? '\n' : ''}`);
      expect(got.off, `seed ${seed}`).toBe(`${wantOff.join('\n')}${wantOff.length > 0 ? '\n' : ''}`);
      if (got.hasArms) withArms++;
      expect(got.hasArms, `seed ${seed}`).toBe(lines.some(l => VARIANT_MARKER_RE.test(l)));
    }
    // Non-vacuity: the generator reaches both shapes.
    expect(withArms, 'no generated body carried an arm').toBeGreaterThan(MAX_CASES / 2);
    expect(withArms, 'every generated body carried an arm').toBeLessThan(MAX_CASES);
  });
});
