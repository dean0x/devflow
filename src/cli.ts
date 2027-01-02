#!/usr/bin/env node

import { Command } from 'commander';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { initCommand } from './cli/commands/init.js';
import { uninstallCommand } from './cli/commands/uninstall.js';
import { ambientCommand } from './cli/commands/ambient.js';
import { memoryCommand } from './cli/commands/memory.js';
import { skillsCommand } from './cli/commands/skills.js';
import { hudCommand } from './cli/commands/hud.js';
import { flagsCommand } from './cli/commands/flags.js';
import { knowledgeCommand } from './cli/commands/knowledge/index.js';
import { curationCommand } from './cli/commands/curation.js';
import { rulesCommand } from './cli/commands/rules.js';
import { debugCommand } from './cli/commands/debug.js';
import { securityCommand } from './cli/commands/security.js';
import { safeDeleteCommand } from './cli/commands/safe-delete.js';
import { proxyCommand } from './cli/commands/proxy.js';
import { agentsCommand } from './cli/commands/agents.js';
import { complianceCommand } from './cli/commands/compliance.js';
import { behaviorCommand } from './cli/commands/behavior.js';
import { tddCommand } from './cli/commands/tdd.js';
import { createDesignCommand } from './cli/commands/design.js';
import { trackerCommand } from './cli/commands/tracker.js';
import { gatesCommand } from './cli/commands/gates.js';
import { archiveCommand, runArchiveCommand } from './cli/commands/archive.js';
import { useSystemProgramPath } from './core/windows-limits.js';

useSystemProgramPath(process.platform, process.env);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const packageRoot = join(__dirname, '..');

// Read version from package.json
const packageJson = JSON.parse(
  readFileSync(join(packageRoot, 'package.json'), 'utf-8')
) as { version: string };

const program = new Command();

program
  .name('devflow')
  .description('Agentic Development Toolkit for Claude Code\n\nEnhance your AI-assisted development with intelligent commands and workflows.')
  .version(packageJson.version, '-v, --version', 'Display version number')
  .helpOption('-h, --help', 'Display help information')
  .addHelpText('after', '\nExamples:\n  $ devflow init                       Install selected Devflow plugins\n  $ devflow init --plugin=implement    Install specific plugin\n  $ devflow init --plugin=implement,code-review  Install multiple plugins\n  $ devflow init --ambient             Enable ambient mode (plugin, hooks, charter)\n  $ devflow memory --status            Check working memory state\n  $ devflow hud --status               Show current HUD config\n  $ devflow security --status          Check security deny list state\n  $ devflow security --disable         Remove the security deny list\n  $ devflow safe-delete --status       Check safe-delete shell function state\n  $ devflow safe-delete --enable       Install safe-delete shell function\n  $ devflow uninstall                  Remove Devflow from Claude Code\n  $ devflow --version                  Show version\n  $ devflow --help                     Show help\n\nDocumentation:\n  https://github.com/dean0x/devflow#readme');

// Register commands
program.addCommand(initCommand);
program.addCommand(uninstallCommand);
program.addCommand(ambientCommand);
program.addCommand(memoryCommand);
program.addCommand(skillsCommand);
program.addCommand(hudCommand);
program.addCommand(flagsCommand);
program.addCommand(knowledgeCommand);
program.addCommand(curationCommand);
program.addCommand(rulesCommand);
program.addCommand(debugCommand);
program.addCommand(securityCommand);
program.addCommand(safeDeleteCommand);
program.addCommand(proxyCommand);
program.addCommand(agentsCommand);
program.addCommand(complianceCommand);
program.addCommand(behaviorCommand);
program.addCommand(tddCommand);
program.addCommand(createDesignCommand(packageRoot));
program.addCommand(trackerCommand);
program.addCommand(gatesCommand);
program.addCommand(archiveCommand);

// Handle no command (bare `devflow`) or unknown subcommand.
// When Commander sees an unrecognised first argument it does not route to any
// registered subcommand; instead the root action fires with that argument
// present in program.args. Detect that case and exit non-zero so callers
// (scripts, CI) can distinguish a typo from a successful no-op help print.
// The root command allows excess arguments only so that this action can name the
// unknown command; every subcommand keeps Commander's own excess-argument error.
program.allowExcessArguments().action(() => {
  if (program.args.length > 0) {
    program.error(`unknown command '${program.args[0]}'`);
  }
  program.help();
});

const cliArgs = process.argv.slice(2);
const archiveHelp = cliArgs.length === 2 && (cliArgs[1] === '--help' || cliArgs[1] === '-h');
if (cliArgs[0] === 'archive' && !archiveHelp) {
  process.exitCode = await runArchiveCommand(cliArgs.slice(1));
} else {
  await program.parseAsync();
}
