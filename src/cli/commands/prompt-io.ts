/**
 * Shared wizard prompt-IO seam for devflow init wizard steps.
 *
 * WizardPromptIO supplies the shared note and boolean select. Steps that
 * need another prompt extend this interface.
 */

import * as p from '@clack/prompts';
import type { SelectOptions } from '@clack/prompts';
import { stripAnsi } from '../../core/ansi.js';
import type { InitSource } from './init-seed.js';

// Leave room for Clack's borders and padding in an 80-column terminal.
const BOX_TEXT_COLUMNS = 74;

function wrapBoxLine(line: string): string[] {
  const parts: string[] = [];
  let text = '';
  let columns = 0;
  for (const word of line.match(/ *[^ ]+| +$/gu) ?? []) {
    const wordColumns = [...word].reduce((sum, char) => sum + (char.charCodeAt(0) > 127 ? 2 : 1), 0);
    if (columns > 0 && columns + wordColumns > BOX_TEXT_COLUMNS) {
      parts.push(text.trimEnd());
      text = '';
      columns = 0;
    }
    for (const char of parts.length > 0 && columns === 0 ? word.trimStart() : word) {
      // Use two columns as an upper bound for a non-ASCII code point.
      const width = char.charCodeAt(0) > 127 ? 2 : 1;
      if (columns + width > BOX_TEXT_COLUMNS) {
        parts.push(text.trimEnd());
        text = '';
        columns = 0;
      }
      text += char;
      columns += width;
    }
  }
  return [...parts, text.trimEnd()];
}

export function formatQuestionBox({ text, cost, current }: {
  text: string;
  cost?: string;
  current: string;
}): string {
  return [text, cost, `Current setting: ${current}`]
    .filter(Boolean).join('\n\n').split(/\r?\n/)
    .flatMap(line => wrapBoxLine(stripAnsi(line).replaceAll('\t', ' '))).join('\n');
}

export type InitAsk = 'all' | 'new' | 'none';

export function resolveAsk(input: {
  isTTY: boolean;
  source: InitSource['kind'];
  recommended?: boolean;
  customize?: boolean;
  plugin?: boolean;
  recommendedAnswer?: boolean;
}): InitAsk {
  if (!input.isTTY || input.recommended || input.plugin) return 'none';
  if (input.customize || input.source === 'rejected') return 'all';
  if (input.source === 'new') return input.recommendedAnswer === true ? 'none' : 'all';
  return 'new';
}

export function shouldAsk(input: {
  ask: InitAsk;
  isNew: boolean;
  hasCliOverride: boolean;
  canRunHere: boolean;
}): boolean {
  return input.canRunHere && !input.hasCliOverride &&
    (input.ask === 'all' || (input.ask === 'new' && input.isNew));
}

// ── Shared types ─────────────────────────────────────────────────────────────

/** Discriminated union returned by every WizardPromptIO method. */
export type PromptOutcome<T> = { kind: 'value'; value: T } | { kind: 'cancel' };

/**
 * Base injectable prompt interface for two-action wizard steps.
 *
 * Carries the shared note + boolean-select seam. Steps that add a third
 * prompt (e.g. compliance multiselect) extend this interface:
 *   export interface CompliancePromptIO extends WizardPromptIO { multiselect: … }
 *
 * Enables unit tests to drive all branches without a real TTY (mirrors the
 * ProxyPreflightDeps pattern in src/cli/commands/proxy.ts).
 */
export interface WizardPromptIO {
  note: (message: string, title: string) => void;
  select: (opts: {
    message: string;
    options: Array<{ value: boolean; label: string; hint?: string }>;
    initialValue: boolean;
  }) => Promise<PromptOutcome<boolean>>;
}

// ── Shared clack adapters ─────────────────────────────────────────────────────

/** Real clack adapter for the note prompt. */
export function clackNote(message: string, title: string): void {
  p.note(message, title);
}

/**
 * Real clack adapter for a select prompt, generic over the option value type T.
 *
 * typescript-05: no `as T` cast on the result path. `p.select<T>` returns
 * `Promise<symbol | T>`; `p.isCancel` is a `(value: unknown) => value is symbol`
 * guard that narrows away the cancel branch, leaving `result: T` without a cast.
 * An `as T` here would mask a future widening of the library's return type.
 *
 * The `as unknown as SelectOptions<T>` on the input is a safe bridge for the
 * unresolved conditional type `Option<T>` — our shape satisfies both branches
 * (Primitive: label optional; non-Primitive: label required) and is strictly
 * narrower, so no value-type information is lost.
 */
export async function clackSelect<T>(opts: {
  message: string;
  options: Array<{ value: T; label: string; hint?: string }>;
  initialValue: T;
}): Promise<PromptOutcome<T>> {
  const result = await p.select<T>(opts as unknown as SelectOptions<T>);
  if (p.isCancel(result)) return { kind: 'cancel' };
  return { kind: 'value', value: result };
}
