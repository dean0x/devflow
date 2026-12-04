/**
 * agents-view barrel — re-exports for easy imports from consumers.
 *
 * CLI-layer module group.
 */

export { reduce, buildRow, buildModelCycle, buildModelProviderLabels, pickerNames, buildPickerNameMap, isDirtyModel, isDirtyEffort, persistedModelFor, persistedEffortFor, unsavedCount, isOffCycle, rowState } from './state.js';
export { renderFrame, FIXED_ROWS, computeViewportHeight, formatAgentName } from './render.js';
export type {
  AgentRow,
  AgentsViewState,
  Intent,
  ReduceResult,
  InitRowInput,
} from './state.js';
export type { RenderDims } from './render.js';
export type { TuiResult, TuiIO } from './terminal.js';
export { runAgentsTui, MAX_KEYPRESSES } from './terminal.js';
