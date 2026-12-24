/**
 * tests/fixtures/forbidden-argv.ts
 *
 * THE list of spellings that skip a permission check, select the skip-all mode or the
 * accept-edits mode, set a default permission mode in a settings file, or pre-approve
 * tools without limiting a path. It is data only and registers no test,
 * so any test file may import it:
 *
 * The hook guard imports this list.
 */

export const FORBIDDEN_ARGV = [
  '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', 'bypassPermissions', '--allowedTools', '--allowed-tools',
  'acceptEdits', '"defaultMode"',
] as const;
