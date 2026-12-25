export * from '@clack/prompts';

export async function select({ message, initialValue, options }) {
  if (message === 'Setup mode') return process.env.TEST_ARCHIVE_SETUP_MODE;
  if (message.startsWith('Keep a private copy')) {
    console.log(message, options.map(option => option.hint).join('\n'));
    const answer = process.env.TEST_ARCHIVE_ANSWER;
    if (answer === 'yes') return true;
    if (answer === 'no') return false;
  }
  return initialValue ?? options[0]?.value;
}

export async function multiselect({ initialValues = [] }) { return initialValues; }
export async function confirm({ initialValue = false }) { return initialValue; }
export function spinner() { return { start() {}, message() {}, stop() {}, clear() {} }; }
