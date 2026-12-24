import { Command } from 'commander';
import * as p from '@clack/prompts';
import { isOptInFeatureOn, writeMachineFeature } from '../../core/feature-switch.js';
import { readGateManifest } from '../../core/gate-level.js';
import { readInstalledVariants, variantRecordStatus, type VariantRecordStatus } from '../../core/installed-variants.js';
import { getDevFlowDirectory } from '../../targets/claude-code/claude-paths.js';
import { getInstallTarget } from '../../targets/claude-code/install-targets.js';
import {
  applyVariantToggle,
  describePostingLeft,
  describeVariantConverge,
  readRunningVersion,
  type ApplyVariantToggleOptions,
} from '../../targets/claude-code/curation-install.js';
import { openBackupSessionOrFail, runWithBackupReport } from './backup-session.js';

type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
type DesignChangeOptions = Omit<ApplyVariantToggleOptions, 'axis' | 'runningVersion'> & { readonly packageRoot: string };

const NOT_INSTALLED = 'Devflow is not installed on this machine. Run `devflow init` first.';

/** Record the choice before the shared converge. A failed converge keeps the choice. */
export async function applyDesignChange(options: DesignChangeOptions): Promise<Result<string | null, readonly string[]>> {
  const { devflowDir, enabled, packageRoot } = options;
  try {
    if (!(await writeMachineFeature(devflowDir, 'design', enabled)).ok) {
      return { ok: false, error: [NOT_INSTALLED] };
    }
  } catch {
    return { ok: false, error: ['Cannot write the design switch. The installed prompts did not change.'] };
  }

  const outcome = await applyVariantToggle({ ...options, axis: 'design', runningVersion: await readRunningVersion(packageRoot) });
  const recorded = `The design switch is recorded as ${enabled ? 'on' : 'off'}.`;
  const remedy = enabled
    ? 'The design check text can still be absent. Run `devflow init`.'
    : 'The design check text can still be installed. Run `devflow init`.';
  if (outcome.kind === 'skipped') return { ok: false, error: [outcome.message, recorded, remedy] };
  if (!outcome.result.converged) return { ok: false, error: [recorded, remedy, ...describePostingLeft(outcome.result.posting)] };
  return { ok: true, value: describeVariantConverge(outcome.result, 'design', enabled) };
}

interface DesignStatus {
  readonly enabled: boolean;
  readonly record: VariantRecordStatus;
}

/** Read the choice and last clean install record without a manifest heal. */
export async function readDesignStatus(devflowDir: string): Promise<Result<DesignStatus, 'not-installed'>> {
  const read = await readGateManifest(devflowDir);
  if (read.kind !== 'object') return { ok: false, error: 'not-installed' };
  const enabled = isOptInFeatureOn(read.raw, 'design');
  return {
    ok: true,
    value: { enabled, record: variantRecordStatus(readInstalledVariants(read.raw.installedVariants), 'design', enabled) },
  };
}

async function showStatus(devflowDir: string): Promise<void> {
  const status = await readDesignStatus(devflowDir);
  if (!status.ok) {
    p.log.error(NOT_INSTALLED);
    process.exitCode = 1;
    return;
  }
  const { enabled, record } = status.value;
  const reminder = record === 'mismatch' || record === 'unknown' ? ' (run devflow init)' : '';
  p.log.info(`State:    ${enabled ? 'enabled' : 'disabled'}`);
  p.log.info(`Prompts:  ${record}${reminder}`);
}

export function createDesignCommand(packageRoot: string): Command {
  return new Command('design')
    .description('Manage the opt-in UI design check in the installed prompts')
    .option('--enable', 'Install the prompts with the UI design check')
    .option('--disable', 'Install the prompts without the UI design check')
    .option('--status', 'Show the switch state and the installed prompt variant')
    .action(async (options: { enable?: boolean; disable?: boolean; status?: boolean }) => {
      const count = [options.enable, options.disable, options.status].filter(flag => flag === true).length;
      if (count > 1) {
        p.log.error('Use only one of --enable, --disable and --status.');
        process.exitCode = 1;
        return;
      }
      if (count === 0) {
        p.log.info('Usage: devflow design --enable | --disable | --status');
        return;
      }

      const devflowDir = getDevFlowDirectory();
      if (options.status === true) {
        await showStatus(devflowDir);
        return;
      }

      const { claudeDir } = getInstallTarget();
      const backups = await openBackupSessionOrFail({ claudeDir, devflowDir, packageRoot });
      if (backups === null) return;
      const enabled = options.enable === true;
      const result = await runWithBackupReport(backups, () => applyDesignChange({
        claudeDir, devflowDir, packageRoot, enabled, backups, warn: message => p.log.warn(message),
      }));
      if (!result.ok) {
        for (const message of result.error) p.log.error(message);
        process.exitCode = 1;
        return;
      }
      p.log.success(`Design check ${enabled ? 'enabled' : 'disabled'}.`);
      if (result.value !== null) p.log.info(`Installed prompts: ${result.value}`);
    });
}
