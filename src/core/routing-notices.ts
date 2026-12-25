import { join } from 'node:path';
import { ensurePrivateFolder, preparePrivateFolder } from './private-folder.js';
import { PROVIDER_NOTICE_CLAIM_DIR } from './provider-state-file.js';
import { logProxyDiagnostic } from './proxy-log.js';

const CODEX_PICTURES = 'External model routing now sends pictures, also from earlier turns, to OpenAI when a request uses a Codex model or fallback. To stop this for Devflow agents and fallbacks, run devflow proxy --provider codex --off, then start a new session. Your own agents and rules do not change.';
const GEMINI_REMOVED = 'External model routing no longer offers Gemini. Agents set to Gemini use their default model. To choose another model, run devflow agents, then start a new session.';

async function hasSavedGeminiAgent(devflowDir: string): Promise<boolean> {
  const { readAgentMapping } = await import('./agent-models.js');
  const mapping = await readAgentMapping(devflowDir);
  return mapping.ok && Object.values(mapping.value.agents).some(
    row => row.provider === 'gemini' || row.model?.startsWith('gemini:'),
  );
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
  await show('gemini-removed-v1', GEMINI_REMOVED, () => hasSavedGeminiAgent(devflowDir));
}
