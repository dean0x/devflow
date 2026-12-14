/**
 * T10 — Frontmatter injection matrix
 *
 * Verifies that rewriteAgentFrontmatter rejects all payloads that contain
 * characters outside the MODEL_NAME_RE charset (S1) and that stripAnsi
 * neutralises terminal-escape sequences of all kinds (S2).
 *
 * AC-S1: rewriteAgentFrontmatter must refuse invalid model names without a write.
 * AC-S1b: rewriteAgentFrontmatter must refuse invalid effort levels without a write.
 * AC-S2: stripAnsi must reduce every terminal-escape payload to plain text.
 */

import { describe, it, expect } from 'vitest';
import {
  rewriteAgentFrontmatter,
  readFrontmatterModel,
  MODEL_NAME_RE,
  isValidModelName,
  type RewriteOptions,
} from '../src/core/agent-frontmatter.js';
import { stripAnsi } from '../src/hud/colors.js';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function makeAgent(model: string, body = 'description: test agent\n'): string {
  return `---\nmodel: ${model}\n---\n${body}`;
}

// ---------------------------------------------------------------------------
// MODEL_NAME_RE and isValidModelName — charset boundary
// ---------------------------------------------------------------------------

describe('MODEL_NAME_RE — accepted model names', () => {
  const validNames = [
    // Devflow aliases
    'sonnet',
    'opus',
    'haiku',
    'fable',
    'inherit',
    // Full Anthropic IDs
    'claude-3-5-sonnet-20241022',
    'claude-sonnet-4-6',
    'claude-opus-3',
    // GPT IDs
    'gpt-5.6-sol',
    'gpt-5.5',
    // Short IDs
    'a',
    // Max-length (64 chars)
    'a' + 'b'.repeat(63),
  ];

  for (const name of validNames) {
    it(`accepts "${name}"`, () => {
      expect(isValidModelName(name)).toBe(true);
    });
  }
});

describe('MODEL_NAME_RE — rejected model names (S1 injection payloads)', () => {
  const invalidNames = [
    // Empty
    '',
    // Starts with non-alphanumeric
    '-claude',
    '.model',
    '_hidden',
    // YAML-breaking characters
    'gpt-4\ntools:\n  - bash',
    'model: evil\n---\nfree: body',
    'claude\r\ntools: [bash]',
    // Shell metacharacters
    'gpt$(rm -rf /)',
    'gpt`id`',
    'gpt;id',
    'gpt&&id',
    'gpt||id',
    'gpt|cat /etc/passwd',
    // Null byte
    'gpt\x00-4',
    // Space
    'gpt 4',
    // Angle brackets
    'gpt<4>',
    // Quotes
    "gpt'4",
    'gpt"4',
    // Colon (YAML separator)
    'gpt:4',
    // Hash (YAML comment)
    'gpt#4',
    // Bracket (YAML flow sequence)
    'gpt[4]',
    // Brace (YAML flow mapping)
    'gpt{4}',
    // At sign
    'gpt@4',
    // Slash (path traversal risk)
    '../etc/passwd',
    'gpt/4',
    // Exceeds 64 chars
    'a' + 'b'.repeat(64),
  ];

  for (const name of invalidNames) {
    it(`rejects ${JSON.stringify(name)}`, () => {
      expect(isValidModelName(name)).toBe(false);
    });
  }
});

// ---------------------------------------------------------------------------
// AC-S1 — rewriteAgentFrontmatter injection gate
// ---------------------------------------------------------------------------

describe('AC-S1 — rewriteAgentFrontmatter rejects injection payloads', () => {
  const injectionPayloads = [
    // Newline injection — would add YAML keys
    'gpt-4\ntools:\n  - bash',
    'gpt-4\r\ntools: [bash]',
    // YAML front-matter escape
    'gpt\n---\nfree: body\n---',
    // Shell metacharacters
    '$(whoami)',
    'a;b',
    'a && b',
    'a || b',
    // Null byte
    'a\x00b',
    // Space in name
    'gpt 4',
    // Empty string
    '',
    // Starts with hyphen (invalid)
    '-bad',
  ];

  const opts: RewriteOptions = { model: '', effort: null };

  for (const payload of injectionPayloads) {
    it(`returns Err('invalid-model') for ${JSON.stringify(payload)}`, () => {
      const original = makeAgent('sonnet');
      const result = rewriteAgentFrontmatter(original, { ...opts, model: payload });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe('invalid-model');
      }
    });

    it(`writes nothing to file content for ${JSON.stringify(payload)}`, () => {
      // The original content must be unchanged (no partial write).
      const original = makeAgent('sonnet');
      const result = rewriteAgentFrontmatter(original, { ...opts, model: payload });
      // Unconditional assertion 1: injection gate must always reject (a
      // conditional guard on result.ok here was the original defect: result.ok is
      // always false for these payloads, so the old assertions NEVER ran).
      expect(result.ok).toBe(false);
      // Unconditional assertion 2: no modified content was produced.
      // Pure-function guarantee: an Err result produces no output content. If a
      // regression causes ok:true, the output must still be byte-identical to the
      // original (no injection reached the file).
      const writtenContent = result.ok ? result.value.content : original;
      expect(writtenContent).toBe(original);
    });
  }

  it('accepts a well-formed model name after a series of rejections', () => {
    const original = makeAgent('sonnet');
    const result = rewriteAgentFrontmatter(original, { model: 'gpt-5.6-sol', effort: null });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const readBack = readFrontmatterModel(result.value.content);
      expect(readBack.ok && readBack.value).toBe('gpt-5.6-sol');
    }
  });
});

it.each(['together', 'claude', 'constructor', 'cursor\nextra: test'])('rejects invalid provider %j', provider => {
  expect(rewriteAgentFrontmatter(makeAgent('sonnet'), { model: 'grok', provider, effort: null }))
    .toEqual({ ok: false, error: 'invalid-provider' });
});

describe('qualified agent model frontmatter', () => {
  it.each(['cursor:composer-2.5', `cursor:A._-${'b'.repeat(124)}`])(
    'writes %s as one plain scalar and changes only the model',
    (model) => {
      const original = '---\nmodel: sonnet\ntools: [Read]\n---\nBody\n';
      const result = rewriteAgentFrontmatter(original, { model, effort: null });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const { content } = result.value;
      expect(model).toMatch(/^cursor:[A-Za-z0-9._-]+$/);
      expect(content).toBe(original.replace('model: sonnet', `model: ${model}`));
      expect(readFrontmatterModel(content)).toEqual({ ok: true, value: model });
    },
  );

  it.each([
    'Cursor:x',
    'kimee:x',
    'together:x',
    'cursor:',
    'cursor:-x',
    `cursor:${'a'.repeat(129)}`,
    'cursor:x\n',
    'cursor:x\r\nlabel: extra',
    'cursor:x\x00',
    'cursor:x$y',
    'cursor:x y',
    'cursor:x"y',
    "cursor:x'y",
    'cursor:x#y',
    'cursor:x/y',
    'cursor:x:y',
  ])('rejects %j before it writes any content', (model) => {
    const result = rewriteAgentFrontmatter(makeAgent('sonnet'), { model, effort: null });
    expect(result).toEqual({ ok: false, error: 'invalid-model' });
  });
});

describe.each([
  ['insert', makeAgent('sonnet')],
  ['replace', '---\nmodel: sonnet\neffort: low\n---\ndescription: test agent\n'],
])('rewriteAgentFrontmatter — effort %s', (_operation, original) => {
  it.each(['high\n', 'unknown', 'inherit', 'default', 'low$&high', 'a$`b', "a$'b", 'pre$1suf'])(
    'refuses effort %j and keeps the original bytes',
    (effort) => {
      const result = rewriteAgentFrontmatter(original, { model: 'opus', effort });
      expect({ result, content: result.ok ? result.value.content : original }).toEqual({
        result: { ok: false, error: 'invalid-effort' },
        content: original,
      });
    },
  );
});

// ---------------------------------------------------------------------------
// AC-S2 — stripAnsi terminal-escape matrix
// ---------------------------------------------------------------------------

describe('AC-S2 — stripAnsi removes all terminal-escape families', () => {
  const escapePayloads: Array<{ label: string; input: string; expected: string }> = [
    // SGR (colour / attribute sequences) — the only family the old pattern covered
    {
      label: 'SGR reset',
      input: '\x1b[0mgpt-5\x1b[0m',
      expected: 'gpt-5',
    },
    {
      label: 'SGR colour',
      input: '\x1b[31mred\x1b[0m',
      expected: 'red',
    },
    {
      label: 'SGR with semicolons',
      input: '\x1b[1;31;40mbold-red-on-black\x1b[0m',
      expected: 'bold-red-on-black',
    },

    // CSI with intermediate bytes (e.g. cursor movement, erase)
    {
      label: 'CSI cursor up',
      input: '\x1b[2Agpt',
      expected: 'gpt',
    },
    {
      label: 'CSI erase line',
      input: 'gpt\x1b[2Kmore',
      expected: 'gptmore',
    },
    {
      label: 'CSI with ? (private)',
      input: '\x1b[?25lgpt\x1b[?25h',
      expected: 'gpt',
    },
    {
      label: 'CSI with intermediate / and final byte',
      input: '\x1b[ @gpt',
      expected: 'gpt',
    },

    // OSC sequences (title set, hyperlinks)
    {
      label: 'OSC BEL-terminated',
      input: '\x1b]0;window title\x07gpt',
      expected: 'gpt',
    },
    {
      label: 'OSC ST-terminated',
      input: '\x1b]8;;https://example.com\x1b\\link text\x1b]8;;\x1b\\gpt',
      expected: 'link textgpt',
    },

    // Two-byte C1 sequences (Fe sequences)
    {
      label: 'ESC-N (SS2)',
      input: '\x1bNgpt',
      expected: 'gpt',
    },
    {
      label: 'ESC-M (reverse index)',
      input: '\x1bMgpt',
      expected: 'gpt',
    },
    {
      label: 'ESC-\\ (ST)',
      input: '\x1b\\gpt',
      expected: 'gpt',
    },

    // C0 control characters (not TAB/LF/CR)
    {
      label: 'NULL byte',
      input: 'gpt\x00name',
      expected: 'gptname',
    },
    {
      label: 'BEL',
      input: 'gpt\x07name',
      expected: 'gptname',
    },
    {
      label: 'BS',
      input: 'gpt\x08name',
      expected: 'gptname',
    },
    {
      label: 'VT (vertical tab)',
      input: 'gpt\x0bname',
      expected: 'gptname',
    },
    {
      label: 'FF (form feed)',
      input: 'gpt\x0cname',
      expected: 'gptname',
    },
    {
      label: 'DEL (0x7f)',
      input: 'gpt\x7fname',
      expected: 'gptname',
    },
    {
      label: 'ESC alone (not part of CSI/OSC/C1)',
      input: 'gpt\x1bname',
      // ESC followed by 'n' (not in [@-Z\\-_] or '[' or ']') falls outside the
      // ANSI_PATTERN and CTRL_PATTERN — 'n' is a printable char. ESC itself
      // is in the C0 range (\x1b = 0x1b = 27 < 0x20) so CTRL_PATTERN strips it;
      // 'n' remains.
      expected: 'gptname',
    },

    // Combination: mixed injection in a model-id-shaped string
    {
      label: 'injection inside model-id',
      input: 'gpt\x1b[31m-5\x1b[0m.6',
      expected: 'gpt-5.6',
    },
  ];

  for (const { label, input, expected } of escapePayloads) {
    it(label, () => {
      expect(stripAnsi(input)).toBe(expected);
    });
  }

  it('leaves plain text unchanged', () => {
    expect(stripAnsi('gpt-5.6-sol')).toBe('gpt-5.6-sol');
    expect(stripAnsi('claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
    expect(stripAnsi('')).toBe('');
  });

  it('preserves TAB and LF (not control-stripped)', () => {
    // TAB (0x09) and LF (0x0a) are the only exempted ASCII controls.
    expect(stripAnsi('\t')).toBe('\t');
    expect(stripAnsi('\n')).toBe('\n');
  });

  it('strips CR (0x0d — in CTRL_PATTERN range 0x0b-0x1f)', () => {
    // CR is a terminal-control character: it moves the cursor to the start of
    // the line and can be used to overwrite visible output.  Strip it.
    expect(stripAnsi('\r')).toBe('');
  });
});
