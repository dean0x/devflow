import { expect } from 'vitest'
import { loadFile } from '../helpers.js'

const finishWord = loadFile('src/assets/mds/tracker/_common.mds')
  .match(/^@define finished_issue_word\(\):\n([A-Za-z]+)\n@end$/m)?.[1]
if (finishWord === undefined) throw new Error('The tracker closing word is absent')
export const TRACKER_FINISH_WORD = finishWord

export type TrackerProvider = 'github' | 'jira' | 'linear'

/** Read the whole-line link patterns from the built PR reference. */
export function collectPasteArms(source: string): Map<string, string> {
  const arms = new Map<string, string>()
  for (const m of source.matchAll(/^\s*\|\s*`([a-z]+)`\s*\|\s*`(\^[^`]+\$)`\s*\|/gm)) {
    arms.set(m[1], m[2])
  }
  return arms
}

export function collectClosingKeywordStep(text: string): string | null {
  return text.split('\n').find(line => line.startsWith('3a. **Closing-keyword rule.**')) ?? null
}

interface ClosingKeywordRule {
  readonly keyword: string
  readonly trailingClass: string
}

export function parseClosingKeywordRule(step: string): ClosingKeywordRule | null {
  const keyword = step.match(/whitespace token matching `([^`]+)`/)?.[1]
  const trailingClass = step.match(/every trailing character in `(\[[^`]+\])`/)?.[1]
  return keyword && trailingClass ? { keyword, trailingClass } : null
}

/** Execute step 3a with the literals from the prompt. */
export function extractCandidates(text: string, rule: ClosingKeywordRule): string[] {
  const keyword = new RegExp(rule.keyword, 'i')
  const trailing = new RegExp(`${rule.trailingClass}+$`)
  const candidates: string[] = []
  for (const line of text.split('\n')) {
    const tokens = line.split(/\s+/).filter(Boolean)
    for (let i = 0; i < tokens.length; i++) {
      if (!keyword.test(tokens[i])) continue
      for (let j = i + 1; j < tokens.length; j++) {
        for (const part of tokens[j].split(',')) {
          const stripped = part.replace(/^\(/, '').replace(trailing, '')
          if (stripped !== '') candidates.push(stripped)
        }
        if (!tokens[j].endsWith(',')) break
      }
    }
  }
  return candidates
}

/** Apply the candidate rules that the built prompt states. Track validates the result. */
export function issueCandidates(prompt: string, provider: TrackerProvider, input: string): string[] {
  const lines = prompt.split('\n')
  const scan = lines.find(line => line.startsWith('**Issue-reference grammar.**'))
  expect(scan).toContain('`#`-prefixed tokens or bare digit runs')
  const keys = lines.find(line => line.startsWith('For `TRACKER=jira` or `TRACKER=linear`,'))
  const shape = keys?.match(/`(\^[^`]+\$)`/)?.[1]
  expect(shape, 'the key rule states an anchored token shape').toBeDefined()
  const key = new RegExp(shape ?? '(?!)')
  const tokens = input.trim().split(keys?.includes('commas') ? /[\s,]+/ : /\s+/).filter(Boolean)
  const legacy = (token: string): boolean => token.startsWith('#') || /^[0-9]+$/.test(token)
  const scanApplies = provider === 'github' || !scan?.includes('For `TRACKER=github`,')
  const referenceOnly = tokens.every(token => (scanApplies && legacy(token)) || key.test(token))
  return tokens.filter(token => (scanApplies && legacy(token)) || (provider !== 'github' && referenceOnly && key.test(token)))
}
