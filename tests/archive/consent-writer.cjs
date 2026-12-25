const { existsSync, writeSync } = require('node:fs');

const [, , modulePath, operation, root, project, version, barrier] = process.argv;
const consent = require(modulePath);
const wait = Atomics.wait;
const wallNow = Date.now;
const started = wallNow();
let releasedAt;
// The lock's retry time starts after the parent releases the test barrier.
Date.now = () => releasedAt === undefined ? started : started + wallNow() - releasedAt;
Atomics.wait = (array, index, value, timeout) => {
  if (releasedAt !== undefined) return wait(array, index, value, timeout);
  writeSync(1, 'waiting\n');
  for (let tick = 0; tick < 600 && !existsSync(barrier); tick += 1) {
    wait(array, index, value, 50);
  }
  if (!existsSync(barrier)) process.exit(2);
  releasedAt = wallNow();
  return 'ok';
};
process.exitCode = (operation === 'projectYes'
  ? consent.projectYes(root, project, version)
  : consent.automaticYes(root, project)).ok ? 0 : 1;
