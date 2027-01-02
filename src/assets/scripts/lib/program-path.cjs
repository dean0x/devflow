'use strict';

/**
 * @param {NodeJS.Platform} platform
 * @param {NodeJS.ProcessEnv} env
 */
function useSystemProgramPath(platform, env) {
  if (platform !== 'win32') return;
  const name = 'NoDefaultCurrentDirectoryInExePath';
  const key = Object.keys(env).find((key) => key.toLowerCase() === name.toLowerCase()) ?? name;
  env[key] = '1';
}

module.exports = { useSystemProgramPath };
