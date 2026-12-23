const { existsSync, writeSync } = require('node:fs');

const [, , modulePath, operation, root, project, version, barrier] = process.argv;
const consent = require(modulePath);
const wait = Atomics.wait;
let announced = false;
Atomics.wait = (array, index, value, timeout) => {
  if (!announced) {
    announced = true;
    writeSync(1, 'waiting\n');
  }
  if (barrier) {
    for (let tick = 0; tick < 100 && !existsSync(barrier); tick += 1) {
      wait(array, index, value, 50);
    }
    if (!existsSync(barrier)) process.exit(2);
  }
  return wait(array, index, value, timeout);
};
process.exitCode = (operation === 'projectYes'
  ? consent.projectYes(root, project, version)
  : consent.automaticYes(root, project)).ok ? 0 : 1;
