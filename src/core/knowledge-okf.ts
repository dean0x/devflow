/** Typed view of the package scripts. The installed helper can be older than the CLI. */
import { join } from 'node:path';
import { scriptsDir } from './assets.js';
import { loadScript, type EvidencePolicyLoadError, type Result, type SurfaceKind } from './evidence-policy.js';

interface Refusal {
  readonly ok: false;
  readonly reason: string;
  readonly paths: readonly string[];
}

export type KnowledgeFile =
  | { readonly kind: 'file'; readonly bytes: Buffer }
  | { readonly kind: 'absent' | 'unsafe' | 'limit' };

type SkipCounts = Readonly<Record<string, number>>;

interface InventoryModule {
  locateInventoryRoot(): Refusal | { readonly ok: true; readonly root: string };
  inventory(root: string): Refusal | {
    readonly ok: true;
    readonly files: ReadonlyMap<string, KnowledgeFile>;
    readonly skipped: SkipCounts;
  };
}

export interface KnowledgeEntry {
  readonly slug: string;
  readonly areas: string;
  readonly description: string;
}

interface KbView {
  readonly description?: string;
  readonly directories: readonly string[];
  readonly title?: string;
  readonly name?: string;
}

interface IndexView {
  readonly entries: readonly KnowledgeEntry[];
  readonly invalidTargets: number;
}

type Parsed<View> =
  | { readonly state: 'eligible' | 'complete'; readonly readable: true; readonly view: View }
  | { readonly state: 'rejected'; readonly readable: true; readonly view: View; readonly reason: string; readonly count: number }
  | { readonly state: 'rejected'; readonly readable: false; readonly reason: string };

type ParsedIndex = Parsed<IndexView> | { readonly state: 'absent'; readonly readable: false };

interface FormatModule {
  parseKb(bytes: Buffer): Parsed<KbView>;
  parseIndex(bytes: Buffer | null, descriptions: ReadonlyMap<string, string>): ParsedIndex;
  listView(index: ParsedIndex, kbs: readonly { readonly slug: string; readonly kb: Parsed<KbView> }[], skipped: SkipCounts): {
    readonly entries: readonly KnowledgeEntry[];
    readonly skipped: SkipCounts;
  };
}

const INVENTORY_SURFACE = Object.freeze({ locateInventoryRoot: 'function', inventory: 'function' } as const satisfies Record<keyof InventoryModule, SurfaceKind>);
const FORMAT_SURFACE = Object.freeze({ parseKb: 'function', parseIndex: 'function', listView: 'function' } as const satisfies Record<keyof FormatModule, SurfaceKind>);

export function loadKnowledgeOkf(dir = scriptsDir()): Result<InventoryModule & FormatModule, EvidencePolicyLoadError> {
  const inventory = loadScript<InventoryModule>(join(dir, 'knowledge-okf.cjs'), INVENTORY_SURFACE);
  if (!inventory.ok) return inventory;
  const format = loadScript<FormatModule>(join(dir, 'lib', 'knowledge-format.cjs'), FORMAT_SURFACE);
  if (!format.ok) return format;
  return { ok: true, value: { ...inventory.value, ...format.value } };
}
