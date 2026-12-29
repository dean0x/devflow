import { join } from 'node:path';
import { ensurePrivateFolder, preparePrivateFolder } from './private-folder.js';
import { PROVIDER_NOTICE_CLAIM_DIR } from './provider-state-file.js';
import { logProxyDiagnostic } from './proxy-log.js';
import { GROK_CHOICE_STEPS, isSavedCursorChoice, type ModelLineEntry } from './routing-providers.js';

const CODEX_PICTURES = 'External model routing now sends pictures, also from earlier turns, to OpenAI when a request uses a Codex model or fallback. To stop this for Devflow agents and fallbacks, run devflow proxy --provider codex --off, then start a new session. Your own agents and rules do not change.';
const GEMINI_REMOVED = 'External model routing no longer offers Gemini. Agents set to Gemini use their default model. To choose another model, run devflow agents, then start a new session.';
const CURSOR_REMOVED = `External model routing no longer offers Cursor or Composer. Agents set to a Cursor model use their default model. Start a new session, because an open session can keep the old model. ${GROK_CHOICE_STEPS} A saved Cursor off does not turn Grok off. To turn Grok off, run devflow proxy --provider grok --off.`;

async function hasSavedAgent(devflowDir: string, matches: (row: ModelLineEntry) => boolean): Promise<boolean> {
  const { readAgentMapping } = await import('./agent-models.js');
  const mapping = await readAgentMapping(devflowDir);
  return mapping.ok && Object.values(mapping.value.agents).some(matches);
}

function isSavedGeminiChoice({ model, provider }: ModelLineEntry): boolean {
  return provider === 'gemini' || model?.startsWith('gemini:') === true;
}

/** A saved agent, a saved mode, a sign-in fallback or a block that says off shows that the user had the Cursor route. */
async function hasSavedCursorData(devflowDir: string): Promise<boolean> {
  if (await hasSavedAgent(devflowDir, isSavedCursorChoice)) return true;
  const { readOverride } = await import('./proxy-providers-override.js');
  const override = readOverride(devflowDir);
  if (override.kind === 'valid' && override.map.cursor !== undefined) return true;
  const { inspectRoutingBase, providerBlockSaysOff, readRoutingBase } = await import('./proxy-state.js');
  const routing = inspectRoutingBase(readRoutingBase(devflowDir));
  if (routing.ok && Object.keys(routing.value.authFallbacks).some(model => isSavedCursorChoice({ model }))) return true;
  return providerBlockSaysOff(devflowDir, 'cursor');
}

/** Print before the claim. Starts at the same time can repeat a notice. */
export async function showRoutingNotices(devflowDir: string, print: (text: string) => void): Promise<void> {
  const folder = join(devflowDir, PROVIDER_NOTICE_CLAIM_DIR);
  const show = async (name: string, text: string, isDue?: () => Promise<boolean>): Promise<void> => {
    try {
      const claim = join(folder, name);
      if (preparePrivateFolder(folder).ok && preparePrivateFolder(claim).ok) return;
      if (isDue !== undefined && !(await isDue())) return;
      print(text);
      if (!ensurePrivateFolder(folder) || !ensurePrivateFolder(claim)) {
        await logProxyDiagnostic(devflowDir, '[routing notices] Cannot claim routing notice.');
      }
    } catch { /* A notice fault must not stop routing or suppress the next notice. */ }
  };

  await show('codex-pictures-v1', CODEX_PICTURES);
  await show('gemini-removed-v1', GEMINI_REMOVED, () => hasSavedAgent(devflowDir, isSavedGeminiChoice));
  await show('cursor-removed-v1', CURSOR_REMOVED, () => hasSavedCursorData(devflowDir));
}
