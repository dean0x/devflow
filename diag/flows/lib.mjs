// Short forms for the steps of a scenario. `v` holds the values of the earlier steps of the same conversation.
/** A Bash line that is taken from an installed prompt: `from` = [file below ~/.claude, regex whose group 1 is the line]. `{name}` is filled from `v` and `map`. */
export const P = (why, file, re, want, o = {}) => ({ tool: 'Bash', why, from: [file, re], want, ...o });
/** A Bash line that the model writes itself (no fixed text in a prompt). */
export const B = (why, command, want, o = {}) => ({ tool: 'Bash', why, input: v => ({ command: typeof command === 'function' ? command(v) : command, description: why }), want, ...o });
export const R = (why, file, want, o = {}) => ({ tool: 'Read', why, input: v => ({ file_path: typeof file === 'function' ? file(v) : file, ...(o.range ?? {}) }), want, ...o });
export const W = (why, file, content, o = {}) => ({ tool: 'Write', why, input: v => ({ file_path: typeof file === 'function' ? file(v) : file, content: typeof content === 'function' ? content(v) : content }), ...o });
export const E = (why, file, a, b, o = {}) => ({ tool: 'Edit', why, input: v => ({ file_path: typeof file === 'function' ? file(v) : file, old_string: a, new_string: b }), ...o });
export const S = (name, want) => ({ tool: 'Skill', why: `Skill ${name}`, input: { skill: name }, want });
/** Spawn an agent. `role` names its script in `agents`; the part before the first `-` is the agent name, or see `types`. */
export const A = (type, role, prompt = '', o = {}) => ({ tool: 'Agent', why: `spawn ${role}`, input: v => ({ subagent_type: type, description: role, run_in_background: false, prompt: `ROLE=${role}\n${typeof prompt === 'function' ? prompt(v) : prompt}` }), ...o });
export const line = (re, key) => (t, v) => { v[key] = re.exec(t.replaceAll('\r', ''))?.[1]; if (!v[key]) throw new Error(`no ${key} in ${t.slice(0, 200)}`); };
/** The settings block that most commands start with. */
export const SETTINGS = file => P('settings line', file, /(node "\$HOME\/\.devflow\/scripts\/resolve-settings\.cjs"[^\n]*)/, /^TRACKER=(github|jira|linear) TRACKER_SOURCE=\S+ TRACKER_WARN=none .*GATE_LEVEL=\w+\nexit=0$/);
export const POLICY = file => P('evidence policy', file, /(node "\$HOME\/\.devflow\/scripts\/resolve-evidence-policy\.cjs"[^\n]*)/, /^EVIDENCE_POLICY=\w+ SOURCE=(?!error)\S+ REF=\S+.*\nexit=0$/);
