const SIGN_IN_STATES = ['signed_in', 'expired', 'signed_out', 'unknown', 'not_checked'] as const;
export type DoctorSignInState = typeof SIGN_IN_STATES[number];
/** The relay never reports `installed`. Devflow derives it for a provider that only the program proves. */
export type ProviderSignInState = DoctorSignInState | 'installed';
export const INSTALLED_LABEL = 'installed, sign-in not checked';

export function isDoctorSignInState(value: unknown): value is DoctorSignInState {
  return SIGN_IN_STATES.some(state => state === value);
}

export function isCanonicalUtc(value: unknown): value is string {
  if (typeof value !== 'string' || value.length !== 24) return false;
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString() === value;
}
