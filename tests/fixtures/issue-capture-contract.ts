/**
 * The labels captured by issue_capture_contract(), with their Track output literals.
 * The seam tests check each (label, operation) pair, not a concatenation of outputs.
 * The build guard uses the same labels to check callers with an inline capture list.
 */

export interface IssueCaptureEntry {
  readonly label: string;
  readonly producerPattern: string;
  /** Every op whose Output template must carry `producerPattern`. */
  readonly producerOps: readonly string[];
}

export const ISSUE_CAPTURE_CONTRACT: readonly IssueCaptureEntry[] = [
  // The issue body is wrapped in <untrusted-issue-body> by every issue-bearing op
  // (Principle 8 containment, commit 75f13e7).
  {
    label: 'ISSUE_CONTENT',
    producerPattern: '<untrusted-issue-body>',
    producerOps: ['prepare-task-issue', 'fetch-issue', 'fetch-issues-batch'],
  },
  {
    label: 'ACCEPTANCE_CRITERIA',
    producerPattern: 'Acceptance Criteria',
    producerOps: ['prepare-task-issue', 'fetch-issue', 'fetch-issues-batch'],
  },
  {
    label: 'ISSUE_REF',
    producerPattern: '## Issue {ISSUE_REF',
    producerOps: ['fetch-issue', 'fetch-issues-batch'],
  },
  // A batch has no single ID or PR link line.
  {
    label: 'ISSUE_ID',
    producerPattern: '- **Issue ID**:',
    producerOps: ['prepare-task-issue', 'fetch-issue'],
  },
  {
    label: 'ISSUE_PR_LINK',
    producerPattern: '- **PR link line**:',
    producerOps: ['prepare-task-issue', 'fetch-issue'],
  },
];
