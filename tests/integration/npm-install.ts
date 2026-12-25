/**
 * The `npm install` commands of the integration tests (#698): a packed devflow tarball
 * for the pack tests, and one exact registry version for the relay handover test.
 *
 * `--no-audit` keeps the install off the registry's audit service. The tests check
 * the package, not the audit, so an outage or a slow answer of that service must not
 * fail them. tests/integration/npm-install-no-audit.test.ts proves that these
 * arguments send no audit request.
 */

/** The npm arguments before the tarball path. */
export const TARBALL_INSTALL_ARGS: readonly string[] = ['install', '--no-save', '--no-audit'];

/** The shell command that installs one tarball with TARBALL_INSTALL_ARGS. */
export function tarballInstallCommand(tgzPath: string): string {
  return `npm ${TARBALL_INSTALL_ARGS.join(' ')} "${tgzPath}"`;
}

/** The npm arguments that install one exact registry version and write a lockfile. No install script runs. */
export function registryInstallArgs(name: string, version: string): string[] {
  return ['install', '--save-exact', '--no-audit', '--ignore-scripts', `${name}@${version}`];
}
