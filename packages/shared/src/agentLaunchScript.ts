// bots: apart from AgentScope.ts so that confinement can read it before the Effect runtime loads.

// Above the user manager's default (200) so agents die before the session, but close
// to it: jobs agents detach with `systemd-run --user` get that default, so a detached
// job using most of memory dies before an agent does.
export const AGENT_OOM_SCORE_ADJ = 300;

export const RAISE_OOM_SCORE_LINE = `{ echo ${AGENT_OOM_SCORE_ADJ} >/proc/self/oom_score_adj; } 2>/dev/null`;

/** Run as `/bin/sh -c <this> t3-agent <command> [args]`. */
export const AGENT_LAUNCH_SCRIPT = [RAISE_OOM_SCORE_LINE, 'exec "$@"'].join("\n");
