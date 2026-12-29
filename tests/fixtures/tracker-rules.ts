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
  const wholeInput = keys?.includes('only if all tokens fit one of the three forms') ?? false
  const referenceOnly = !wholeInput || tokens.every(token => legacy(token) || key.test(token))
  return tokens.filter(token => legacy(token) || (provider !== 'github' && referenceOnly && key.test(token)))
}

/**
 * Apply the notice rule that the built prompt states: the line it prints for keys that Track does not
 * get, or null. The conditions, the key test and the line all come from the prompt.
 */
export function trackerNotice(prompt: string, settingsLine: string, input: string): string | null {
  const rule = prompt.split('\n').find(line => line.startsWith('For `TRACKER=github`'))
  if (rule === undefined || !rule.includes('add no key')) return null
  const [lead, ...rest] = rule.split(', ')
  const fields = settingsLine.split(' ')
  const [tracker, field, clear] = [...lead.matchAll(/`([^`]+)`/g)].map(match => match[1])
  if (!lead.endsWith(`with \`${field}\` not \`${clear}\``) || !fields.includes(tracker) || fields.includes(`${field}=${clear}`)) return null
  const keys = issueCandidates(prompt, 'jira', input).filter(token => !/^#|^[0-9]+$/.test(token))
  const wholeInputToTrack = prompt.includes('set `ISSUE_INPUT` to the whole `COMMAND_INPUT` only for a single whitespace-delimited token')
  const trackGetsKey = rest.join(', ').includes('Track does not get') && wholeInputToTrack && !/\s/.test(input.trim())
  const line = rule.match(/`([^`]*\{keys\} [^`]*)`$/)?.[1]
  return line === undefined || keys.length === 0 || trackGetsKey ? null : line.replace('{keys}', keys.join(', '))
}
