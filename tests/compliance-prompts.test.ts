/**
 * Tests for src/cli/commands/compliance-prompts.ts
 *
 * Covers:
 *   - runComplianceStep: step semantics via fake recorded IO (injectable prompts)
 *   - Shared framework choices for the compliance command
 *   - TP-43 (AC-37): the compiled prompts that run the compliance lens — gated on the
 *     settings line, loading only the framework references they are given
 *
 * Assertions cover concrete output values, not types, and every
 * significant branch has a test that can go red when behavior changes.
 * runComplianceStep never calls process.exit or throws — tests
 * verify the returned discriminated union drives all caller decisions.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'fs';
import * as path from 'path';
import {
  runComplianceStep,
  frameworkChoices,
  FRAMEWORK_SELECT_MESSAGE,
  type CompliancePromptIO,
  type PromptOutcome,
} from '../src/cli/commands/compliance-prompts.js';
import { COMPLIANCE_FRAMEWORKS } from '../src/core/compliance.js';
import { composeComplianceSkill } from '../src/core/compliance-compose.js';
import { ROOT, requireDistFile, requireDistFiles, resolveAgentSource, resolveVariantOffSource, walkFiles } from './helpers.js';

// ── Fake prompt builder ────────────────────────────────────────────────────────

/**
 * Build a fake CompliancePromptIO from queued responses.
 * Responses are consumed in order; the test fails loudly if a prompt is called
 * more times than responses were queued.
 */
function makePrompts(noteFn?: (message: string, title: string) => void) {
  const selectQueue: PromptOutcome<boolean>[] = [];
  const multiselectQueue: PromptOutcome<string[]>[] = [];
  let lastMultiselectOpts: Parameters<CompliancePromptIO['multiselect']>[0] | null = null;

  const prompts: CompliancePromptIO = {
    note: noteFn ?? vi.fn(),
    select: async (): Promise<PromptOutcome<boolean>> => {
      const next = selectQueue.shift();
      if (!next) throw new Error('No select response queued — test missing a queued outcome');
      return next;
    },
    multiselect: async (opts): Promise<PromptOutcome<string[]>> => {
      lastMultiselectOpts = opts;
      const next = multiselectQueue.shift();
      if (!next) throw new Error('No multiselect response queued — test missing a queued outcome');
      return next;
    },
  };

  return { prompts, selectQueue, multiselectQueue, getLastMultiselectOpts: () => lastMultiselectOpts };
}

// ── runComplianceStep — step semantics ────────────────────────────────────────

describe('runComplianceStep', () => {
  it('fresh enable + framework selection → resolved with enabled:true and selected frameworks', async () => {
    const { prompts, selectQueue, multiselectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: true });
    multiselectQueue.push({ kind: 'value', value: ['gdpr', 'hipaa'] });

    const result = await runComplianceStep({
      seed: { enabled: false, frameworks: [] },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.state).toEqual({ enabled: true, frameworks: ['gdpr', 'hipaa'] });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].level).toBe('success');
    expect(result.messages[0].text).toContain('gdpr, hipaa');
  });

  it('No selection skips the multiselect and returns disabled with preserved frameworks', async () => {
    const { prompts, selectQueue, multiselectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: false });
    // multiselectQueue is empty — multiselect must NOT be called when No is chosen

    const result = await runComplianceStep({
      seed: { enabled: true, frameworks: ['sox'] },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.state.enabled).toBe(false);
    // Disable-keeps-frameworks: existing frameworks are preserved in the state
    expect(result.state.frameworks).toEqual(['sox']);
    expect(result.messages[0].level).toBe('info');
    expect(result.messages[0].text).toContain('devflow compliance --enable');
    // multiselectQueue was never touched — multiselect was not called
    expect(multiselectQueue).toHaveLength(0);
  });

  it('Enter-through (initialValue=true, multiselect initialValues=[gdpr]) preserves seeded values', async () => {
    const { prompts, selectQueue, multiselectQueue, getLastMultiselectOpts } = makePrompts();
    // User presses Enter — clack returns the initialValue
    selectQueue.push({ kind: 'value', value: true });
    multiselectQueue.push({ kind: 'value', value: ['gdpr'] });

    const result = await runComplianceStep({
      seed: { enabled: true, frameworks: ['gdpr'] },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.state).toEqual({ enabled: true, frameworks: ['gdpr'] });
    // Verify multiselect was seeded with existing frameworks
    const msOpts = getLastMultiselectOpts();
    expect(msOpts).not.toBeNull();
    expect(msOpts).toMatchObject({ message: 'Which standards?', initialValues: ['gdpr'], required: false });
  });

  it('disable-keeps-frameworks: No on a seed with frameworks → state preserves the frameworks', async () => {
    const { prompts, selectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: false });

    const result = await runComplianceStep({
      seed: { enabled: true, frameworks: ['hipaa', 'pci-dss'] },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.state.enabled).toBe(false);
    expect(result.state.frameworks).toEqual(['hipaa', 'pci-dss']);
  });

  it('zero-selection (Yes + empty multiselect) → message contains "generic controls only"', async () => {
    const { prompts, selectQueue, multiselectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: true });
    multiselectQueue.push({ kind: 'value', value: [] });

    const result = await runComplianceStep({
      seed: { enabled: false, frameworks: [] },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.state).toEqual({ enabled: true, frameworks: [] });
    expect(result.messages[0].text).toContain('generic controls only');
  });

  it('cancel at enable select → kind=cancelled', async () => {
    const { prompts, selectQueue } = makePrompts();
    selectQueue.push({ kind: 'cancel' });

    const result = await runComplianceStep({
      seed: { enabled: false, frameworks: [] },
      prompts,
    });

    expect(result.kind).toBe('cancelled');
  });

  it('cancel at framework multiselect → kind=cancelled', async () => {
    const { prompts, selectQueue, multiselectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: true });
    multiselectQueue.push({ kind: 'cancel' });

    const result = await runComplianceStep({
      seed: { enabled: false, frameworks: [] },
      prompts,
    });

    expect(result.kind).toBe('cancelled');
  });

  it('mutation safety: returned frameworks array does not alias seed.frameworks', async () => {
    const seedFrameworks = ['gdpr'];
    const { prompts, selectQueue, multiselectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: true });
    // multiselect returns the same reference test was about to put in seed — library may return
    // any array; the runner must defensively copy before seeding and after.
    const returnedFromMultiselect = ['gdpr', 'soc2'];
    multiselectQueue.push({ kind: 'value', value: returnedFromMultiselect });

    const result = await runComplianceStep({
      seed: { enabled: false, frameworks: seedFrameworks },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    // The returned frameworks array is the one from the multiselect response (fine)
    expect(result.state.frameworks).toEqual(['gdpr', 'soc2']);
    // Verify the seed itself was not mutated
    expect(seedFrameworks).toEqual(['gdpr']);
  });

  it('mutation safety (No path): returned frameworks array is a copy, not alias of seed.frameworks', async () => {
    const seedFrameworks = ['hipaa'];
    const { prompts, selectQueue } = makePrompts();
    selectQueue.push({ kind: 'value', value: false });

    const result = await runComplianceStep({
      seed: { enabled: true, frameworks: seedFrameworks },
      prompts,
    });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    // The returned frameworks should equal seedFrameworks in content
    expect(result.state.frameworks).toEqual(['hipaa']);
    // But must NOT be the same reference
    expect(result.state.frameworks).not.toBe(seedFrameworks);
  });

  it('ends the box with all saved standards', async () => {
    const note = vi.fn();
    const { prompts, selectQueue } = makePrompts(note);
    selectQueue.push({ kind: 'value', value: false });

    await runComplianceStep({
      seed: { enabled: true, frameworks: ['gdpr', 'hipaa', 'pci-dss', 'soc2', 'iso-27001', 'sox'] },
      prompts,
    });

    expect(note).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/Current setting: On \(GDPR, HIPAA, PCI DSS, SOC 2, ISO 27001, SOX\)$/), 'Compliance',
    );
  });

  it.each([
    [[], 'not set'],
    [['hipaa'], 'Off (saved: HIPAA)'],
  ] as const)('shows the off state with saved standards %j', async (frameworks, current) => {
    const note = vi.fn();
    const { prompts, selectQueue } = makePrompts(note);
    selectQueue.push({ kind: 'value', value: false });

    await runComplianceStep({ seed: { enabled: false, frameworks: [...frameworks] }, prompts });

    expect(note).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`Current setting: ${current}`), 'Compliance');
  });
});

// ── AC-32 (#648): the wizard names the posting effect ───────────────────────────

describe('runComplianceStep names the posting effect (AC-32)', () => {
  function recordingPrompts(answer: boolean) {
    const note = vi.fn<CompliancePromptIO['note']>();
    const select = vi.fn<CompliancePromptIO['select']>().mockResolvedValue({ kind: 'value', value: answer });
    const multiselect = vi.fn<CompliancePromptIO['multiselect']>().mockResolvedValue({ kind: 'value', value: [] });
    return { prompts: { note, select, multiselect } };
  }

  it('says where compliance posts results and names the cost once', async () => {
    const { prompts } = recordingPrompts(false);
    await runComplianceStep({ seed: { enabled: false, frameworks: [] }, prompts });

    expect(prompts.note).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(
      'It posts test and review results to GitHub or your issue tracker.',
    ), 'Compliance');
    expect(prompts.note.mock.calls[0]?.[0]).toContain('Cost: one more reviewer in each code review.');
  });

  it('asks only the short Yes or No question below the box', async () => {
    const { prompts } = recordingPrompts(false);
    await runComplianceStep({ seed: { enabled: false, frameworks: [] }, prompts });

    expect(prompts.select).toHaveBeenCalledExactlyOnceWith({
      message: 'Turn on compliance?',
      options: [{ value: true, label: 'Yes' }, { value: false, label: 'No' }],
      initialValue: false,
    });
    expect(prompts.multiselect).not.toHaveBeenCalled();
  });

  it('the disabled message says no posting step is installed', async () => {
    const { prompts } = recordingPrompts(false);
    const result = await runComplianceStep({ seed: { enabled: true, frameworks: ['gdpr'] }, prompts });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.messages[0].text).toContain('no step that posts is installed');
    expect(result.messages[0].text).toContain('devflow compliance --enable');
  });

  it('the enabled message says the posting steps are installed', async () => {
    const { prompts } = recordingPrompts(true);
    const result = await runComplianceStep({ seed: { enabled: false, frameworks: [] }, prompts });

    expect(result.kind).toBe('resolved');
    if (result.kind !== 'resolved') return;
    expect(result.messages[0].text).toContain('the steps that post are installed');
  });
});

// ── Shared helpers ─────────────────────────────────────────────────────────────

describe('frameworkChoices', () => {
  it('returns one entry per COMPLIANCE_FRAMEWORKS entry', () => {
    const choices = frameworkChoices();
    expect(choices).toHaveLength(COMPLIANCE_FRAMEWORKS.length);
  });

  it('each choice has value, label, hint from the registry', () => {
    const choices = frameworkChoices();
    for (const [i, fw] of COMPLIANCE_FRAMEWORKS.entries()) {
      expect(choices[i]).toEqual({ value: fw.id, label: fw.label, hint: fw.hint });
    }
  });

  it('FRAMEWORK_SELECT_MESSAGE is the canonical multiselect message', () => {
    expect(FRAMEWORK_SELECT_MESSAGE).toContain('Select compliance frameworks');
    expect(FRAMEWORK_SELECT_MESSAGE).toContain('Enter to skip');
  });
});

describe('compliance standards in the wizard', () => {
  it('offers each standard by name and saves its ID', async () => {
    const { prompts, selectQueue, multiselectQueue, getLastMultiselectOpts } = makePrompts();
    selectQueue.push({ kind: 'value', value: true });
    multiselectQueue.push({ kind: 'value', value: ['soc2'] });

    const result = await runComplianceStep({ seed: { enabled: false, frameworks: [] }, prompts });

    expect(getLastMultiselectOpts()?.options).toEqual([
      { value: 'gdpr', label: 'GDPR' }, { value: 'hipaa', label: 'HIPAA' }, { value: 'pci-dss', label: 'PCI DSS' },
      { value: 'soc2', label: 'SOC 2' }, { value: 'iso-27001', label: 'ISO 27001' }, { value: 'sox', label: 'SOX' },
    ]);
    expect(result).toMatchObject({ kind: 'resolved', state: { frameworks: ['soc2'] } });
  });

  it('describes a choice with no standards in place of a catalogue', async () => {
    const note = vi.fn();
    const { prompts, selectQueue } = makePrompts(note);
    selectQueue.push({ kind: 'value', value: false });

    await runComplianceStep({ seed: { enabled: true, frameworks: [] }, prompts });

    expect(note).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('None selected = general checks.'), 'Compliance');
    expect(note).toHaveBeenCalledWith(expect.stringContaining('Current setting: On (general checks)'), 'Compliance');
  });
});

// ── TP-43 (AC-37): the compiled lens reads the settings line, never the file set ──
//
// Every install carries all six framework references (D-COMPLIANCE-INSTALL-ALWAYS),
// so a prompt that let file presence choose frameworks would load all six on every
// machine. The chain instead runs: settings line `COMPLIANCE` → `COMPLIANCE_FRAMEWORKS`
// (and `COMPLIANCE_ACTIVE`) in the command → the directive in the spawn prompt, only when
// the lens is on (D-COMPLIANCE-INJECT; tests/guards/compliance-injection.test.ts holds the
// spawn side) → the agent loads `references/{id}.md` for those ids alone (D-COMPLIANCE-REPO-LENS).
//
// NOT covered: whether the model obeys the text. That is behaviour, not text; the
// S23 scenario in compliance-e2e.test.ts pins the resolver's side (a hipaa repo on a
// compliance-off machine resolves COMPLIANCE=hipaa, and hipaa.md is installed).

/** The one mapping sentence both gate hosts expand, and the two pass-through hosts carry. */
const FRAMEWORKS_SENTENCE =
  "`COMPLIANCE_FRAMEWORKS` is the settings line's `COMPLIANCE` with `generic` written `none`: `off`, `none`, or the framework ids the machine and this repository declare.";
const ACTIVE_SENTENCE = '`COMPLIANCE_ACTIVE` is `true` unless `COMPLIANCE_FRAMEWORKS` is `off`.';

/**
 * Named collector: lines that let INSTALLED FILES choose the frameworks — the rule
 * install-all made false. Shared by the live sweep and the known-bad probe.
 */
function collectPresenceSelection(file: string, content: string): string[] {
  const PRESENCE = [
    /Active frameworks = the `references\/\{id\}\.md` files present/,
    /presence in the installed skill directory is the authoritative/i,
    /identified from installed `references\/\{id\}\.md` files/,
    /skills\/devflow:compliance\/SKILL\.md` exists/,
  ];
  return content.split('\n').flatMap((line, i) =>
    PRESENCE.some(re => re.test(line)) ? [`${file}:${i + 1}: ${line.trim().slice(0, 100)}`] : []);
}

function src(rel: string): string {
  return readFileSync(path.join(ROOT, rel), 'utf-8');
}

describe('TP-43 (AC-37): the compiled compliance lens loads only the ids the settings line resolves', () => {
  it('both gate hosts set the lens from the settings line and gate the compliance agent on COMPLIANCE_ACTIVE', () => {
    for (const host of ['code-review.md', 'plan.md']) {
      const text = requireDistFile(host);
      expect(text, `${host}: the mapping sentence`).toContain(FRAMEWORKS_SENTENCE);
      expect(text, `${host}: COMPLIANCE=off switches the lens off`).toContain(ACTIVE_SENTENCE);
      expect(text, `${host}: the lens resolves after the settings block`).toMatch(
        /\*\*Resolve the settings line\*\*[\s\S]*\*\*Set the compliance lens\*\* from that line/,
      );
    }
    expect(requireDistFile('plan.md')).toContain('| compliance | Regulatory gaps');
    expect(requireDistFile('plan.md')).toContain('(only when COMPLIANCE_ACTIVE) |');
  });

  it('every build of /code-review adds compliance to every review while the lens is on, on no path or content condition', () => {
    const builds = [
      requireDistFile('code-review.md'),
      ...(['curation-off', 'compliance-off', 'both-off'] as const).map(key => resolveVariantOffSource(key, 'commands', 'code-review')),
    ];
    for (const text of builds) {
      expect(text).toContain(
        'While `COMPLIANCE_ACTIVE` is `true`, add `compliance` to REVIEW_FOCUS_LIST after the narrowing: ' +
          'every `DIFF_CLASS`, every `GATE_LEVEL`. No path, file name or file content decides it.',
      );
      expect(text).not.toContain('touches regulated surface');
      expect(text).toContain('| compliance | lens-gated | diff.patch |');
    }
  });

  it('/implement, /resolve and /debug set the Code directive from the lens without gating on it', () => {
    for (const host of ['implement.md', 'resolve.md', 'debug.md']) {
      const text = requireDistFile(host);
      expect(text, `${host}: the mapping sentence`).toContain(FRAMEWORKS_SENTENCE);
      expect(text, `${host}: a pass-through host never gates on the lens`).not.toContain('COMPLIANCE_ACTIVE');
    }
  });

  it('the directives and the skills that run the lens load references for the given ids only', () => {
    // D-COMPLIANCE-INJECT: the instruction lives in the command's directive, not in an agent body.
    const LOAD_RULE = 'load references/{id}.md only for the ids in <ids> (none: generic controls only)';
    for (const host of ['implement.md', 'resolve.md', 'debug.md', 'code-review.md', 'plan.md']) {
      expect(requireDistFile(host), `${host}: the directive's load rule`).toContain(LOAD_RULE);
    }
    for (const slug of ['code', 'fix', 'refactor', 'review', 'design']) {
      expect(resolveAgentSource(slug).content, `${slug}: the body carries no lens input`).not.toContain('COMPLIANCE_FRAMEWORKS');
    }
    expect(src('src/assets/skills/gap-analysis/references/compliance.md')).toContain(
      "the compliance skill's `references/{id}.md` only for the ids the spawn's compliance directive names",
    );
  });

  it('a compliance-off machine\'s skill (neutral stamp) sends a hipaa lens to references/hipaa.md alone', () => {
    const { content } = composeComplianceSkill(src('src/assets/skills/compliance/SKILL.md'), [], new Map());
    expect(content).toContain('The machine declares no framework.');
    expect(content).toContain('(named in your prompt; this machine\'s plus the repository\'s) are the frameworks in force.');
    expect(content).toContain('Load `references/{id}.md` for each given id and no other; `none` means generic controls only.');
    // No framework is named by the neutral stamp, so nothing but the given ids points anywhere.
    for (const fw of COMPLIANCE_FRAMEWORKS) expect(content).not.toContain(`references/${fw.id}.md`);
  });

  it('the installed skill names no lens input: the ids reach an agent only in its prompt (D-COMPLIANCE-INJECT)', () => {
    // The rule's `${DEVFLOW_COMPLIANCE_FRAMEWORKS}` stamp token is a different name; the word boundary keeps it out.
    const LENS_INPUT = /\bCOMPLIANCE_FRAMEWORKS\b/;
    expect(LENS_INPUT.test('the ids given (`COMPLIANCE_FRAMEWORKS`)'), 'known-bad: a named lens input is caught').toBe(true);
    expect(LENS_INPUT.test('${DEVFLOW_COMPLIANCE_FRAMEWORKS}'), 'the rule stamp token is not a lens input').toBe(false);
    const source = src('src/assets/skills/compliance/SKILL.md');
    for (const ids of [[], ['hipaa'], ['gdpr', 'soc2']]) {
      const { content } = composeComplianceSkill(source, ids, new Map());
      expect(content.length, 'the composed skill is empty — the check would pass vacuously').toBeGreaterThan(2_000);
      expect(content, `stamp [${ids.join(',')}]`).not.toMatch(LENS_INPUT);
    }
  });

  it('no compiled command, agent or skill lets installed files choose the frameworks', () => {
    const corpus: Array<{ file: string; content: string }> = [
      ...requireDistFiles().map(f => ({ file: `dist/commands/${f}`, content: requireDistFile(f) })),
      ...walkFiles(path.join(ROOT, 'src', 'assets', 'agents'), f => f.endsWith('.md') || f.endsWith('.mds'))
        .map(f => ({ file: path.relative(ROOT, f), content: readFileSync(f, 'utf-8') })),
      ...walkFiles(path.join(ROOT, 'src', 'assets', 'skills'), f => f.endsWith('SKILL.md'))
        .map(f => ({ file: path.relative(ROOT, f), content: readFileSync(f, 'utf-8') })),
    ];
    expect(corpus.length, 'the sweep scanned nothing').toBeGreaterThan(30);
    expect(corpus.flatMap(({ file, content }) => collectPresenceSelection(file, content))).toEqual([]);
  });

  it('known-bad probe: the retired presence rules are reported by the same collector', () => {
    const seeded = [
      'Active frameworks = the `references/{id}.md` files present in the installed skill; never fabricate.',
      'File presence in the installed skill directory is the authoritative signal: if a',
      '- [ ] Active frameworks identified from installed `references/{id}.md` files; controls applied',
      'When `~/.claude/skills/devflow:compliance/SKILL.md` exists AND the task touches regulated surface',
    ].join('\n');
    expect(collectPresenceSelection('probe.md', seeded)).toHaveLength(4);
  });
});
