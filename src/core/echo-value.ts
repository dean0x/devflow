/**
 * Render an untrusted value for a terminal message.
 *
 * A neutral home for the sanitizer that every parser echoing a rejected value
 * shares (the tracker provider and the gate level today), so no parser imports
 * another feature's module just to reach it.
 */

/** Longest rejected value echoed back to the terminal, in CODE POINTS, unless the caller names another. */
const MAX_ECHOED_VALUE = 40;

/** Replace terminal controls. Keep layout or Windows line ends only when requested. */
export function neutralizeTerminalControls(text: string, keepLayout: boolean | 'crlf' = false): string {
  // Match C0, DEL and C1. Use escapes, not literal control bytes in the source.
  // eslint-disable-next-line no-control-regex
  if (keepLayout === 'crlf') return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/g, '?');
  // eslint-disable-next-line no-control-regex
  return text.replace(keepLayout ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x1f\x7f-\x9f]/g, '?');
}

/**
 * Render an untrusted token for a terminal message.
 *
 * Rejected values are echoed so the user can see what they typed, so they are
 * third-party input at a display sink: control characters (terminal escapes,
 * BEL, newlines) are replaced and the value is truncated.
 *
 * `maxLength` is the cut, in code points. A caller that echoes a whole message (a name
 * inside a sentence) names a longer bound; anything that is not a positive integer takes
 * the default, so the render stays bounded whatever a caller passes.
 *
 * Takes `unknown`, and a non-string renders as its TYPE: the never-throws
 * contract of the callers has to hold for what reaches this sink, not
 * only for what the signature says — a caller reads hand-editable
 * files, and a caller-side guard is one edit from being gone. Naming the type
 * also keeps the render total, where `String()` would hand control to a
 * caller-supplied `toString` — itself both a throw path and an echo path this
 * function exists to close.
 */
export function describeEchoedValue(raw: unknown, maxLength: number = MAX_ECHOED_VALUE): string {
  if (typeof raw !== 'string') return `<${raw === null ? 'null' : typeof raw}>`;
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : MAX_ECHOED_VALUE;
  const stripped = neutralizeTerminalControls(raw);
  // Cut by CODE POINT. `slice` cuts UTF-16 code units, so a cut landing inside an
  // astral character (emoji, CJK ext-B) emits the lone surrogate half of it.
  const points = [...stripped];
  return points.length > limit
    ? `${points.slice(0, limit).join('')}…`
    : stripped;
}
