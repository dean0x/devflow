'use strict';

const path = require('node:path');

function resolveScratchHome({ home, systemHome, userProfile, temp, accountHome, platform }, realpath) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const key = value => windows ? value.toLowerCase() : value;
  const homes = windows ? [home, systemHome, userProfile] : [home, systemHome];
  if (homes.some(value => !value || !paths.isAbsolute(value))) {
    return { error: 'requires an absolute HOME that matches the system home' };
  }
  const canonicalHome = realpath(home);
  if (homes.slice(1).some(value => key(realpath(value)) !== key(canonicalHome))) {
    return { error: 'requires HOME to match the system home' };
  }
  const below = (parent, child) => {
    const relative = paths.relative(key(parent), key(child));
    return relative !== '' && !paths.isAbsolute(relative) && relative.split(paths.sep)[0] !== '..';
  };
  const canonicalAccountHome = realpath(accountHome);
  if (key(canonicalHome) === key(canonicalAccountHome) || below(canonicalHome, canonicalAccountHome)) {
    return { error: 'rejects the account home or its parent' };
  }
  if (!below(realpath(temp), canonicalHome)) return { error: 'requires HOME below the temp folder' };
  return { home: canonicalHome };
}

module.exports = { resolveScratchHome };
