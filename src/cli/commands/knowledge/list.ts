/** devflow knowledge list — read the bounded feature knowledge inventory. */
import { basename } from 'node:path';
import * as p from '@clack/prompts';
import color from 'picocolors';
import { limitHere } from '../../../core/windows-limits.js';
import { loadKnowledgeOkf, type KnowledgeFile } from '../../../core/knowledge-okf.js';

const INDEX = '.devflow/features/index.md';

function warnSkipped(skipped: Readonly<Record<string, number>>): void {
  const reasons = Object.keys(skipped).sort();
  const count = reasons.reduce((total, reason) => total + skipped[reason], 0);
  const detail = reasons.map((reason) => `${skipped[reason]} ${reason}`).join(', ');
  const incomplete = reasons.some((reason) => reason === 'limit' || reason === 'bounds') ? '; listing is incomplete' : '';
  p.log.warn(`Skipped ${count} ${count === 1 ? 'item' : 'items'} (${detail})${incomplete}.`);
}

function countRefusal(file: KnowledgeFile, skipped: Record<string, number>): void {
  if (file.kind === 'unsafe') skipped['unsafe path'] = (skipped['unsafe path'] ?? 0) + 1;
  if (file.kind === 'limit') skipped.limit = (skipped.limit ?? 0) + 1;
}

/** Replace control and invisible format characters before display. */
function display(text: string): string {
  return text.replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, ' ');
}

function reportError(message: string): void {
  p.log.error(message);
  process.exitCode = 1;
}

export async function handleList(): Promise<void> {
  const limit = limitHere('knowledge');
  if (limit !== null) {
    p.log.info(`${limit} To see the knowledge bases of this project, read ${INDEX}.`);
    return;
  }
  const loaded = loadKnowledgeOkf();
  if (!loaded.ok) {
    reportError(`Cannot load the feature knowledge reader (${basename(loaded.error.path)}: ${loaded.error.kind}).`);
    return;
  }

  const reader = loaded.value;
  const location = reader.locateInventoryRoot();
  if (!location.ok) {
    reportError(`Cannot read the feature knowledge root (${location.reason}).`);
    return;
  }

  const root = location.root;
  const inventory = reader.inventory(root);
  if (!inventory.ok) {
    if (inventory.reason === 'limit' || inventory.reason === 'unsafe path') warnSkipped({ [inventory.reason]: 1 });
    else reportError(`Cannot read the feature knowledge inventory (${inventory.reason}).`);
    return;
  }

  p.intro(color.cyan('Feature Knowledge Bases'));
  const skipped = { ...inventory.skipped };
  const kbs = [];
  const descriptions = new Map<string, string>();
  let index: Buffer | null = null;
  for (const [name, file] of inventory.files) {
    if (file.kind !== 'file') countRefusal(file, skipped);
    else if (name === INDEX) index = file.bytes;
    else {
      const slug = name.split('/')[2];
      const kb = reader.parseKb(file.bytes);
      if (kb.readable && kb.view.description !== undefined) descriptions.set(slug, kb.view.description);
      kbs.push({ slug, kb });
    }
  }
  const view = reader.listView(reader.parseIndex(index, descriptions), kbs, skipped);
  const hasSkips = Object.keys(view.skipped).length !== 0;
  if (hasSkips) warnSkipped(view.skipped);

  if (view.entries.length === 0 && !hasSkips) {
    p.log.info(
      'No feature knowledge bases found. /devflow:implement can create the first base from durable knowledge.',
    );
  } else if (view.entries.length > 0) {
    p.log.info(`Found ${view.entries.length} feature knowledge base${view.entries.length === 1 ? '' : 's'} in ${color.dim(display(root))}`);
    console.log('');
    for (const entry of view.entries) {
      console.log(`  ${color.bold(entry.slug)}`);
      console.log(`    areas:      ${color.dim(display(entry.areas))}`);
      console.log(`    use when:   ${color.dim(display(entry.description))}`);
      console.log('');
    }
  }

  p.outro('');
}
