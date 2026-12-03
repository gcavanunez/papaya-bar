import os from 'node:os'
import path from 'node:path'

const APP = 'papaya-sync'

/**
 * Where papaya-sync keeps things, by the XDG conventions. Each root can be moved on its own
 * (PAPAYA_SYNC_CONFIG_DIR and so on), which tests use to stay away from real data.
 */
export function roots(env: Record<string, string | undefined> = process.env) {
	const home = os.homedir()
	const xdg = (name: string, fallback: string) => env[name] || path.join(home, fallback)
	return {
		config: env.PAPAYA_SYNC_CONFIG_DIR || path.join(xdg('XDG_CONFIG_HOME', '.config'), APP),
		data: env.PAPAYA_SYNC_DATA_DIR || path.join(xdg('XDG_DATA_HOME', '.local/share'), APP),
		state: env.PAPAYA_SYNC_STATE_DIR || path.join(xdg('XDG_STATE_HOME', '.local/state'), APP),
	}
}

export type Roots = ReturnType<typeof roots>

export const files = (root: Roots = roots()) => ({
	/** How the service listens, who it trusts, and how it sends email (0600: holds the Resend key) */
	serviceConfig: path.join(root.config, 'service.json'),
	/** Written by the running service: its address and pid, for `papaya-sync service status` */
	registration: path.join(root.state, 'service.json'),
	/** Every account, browser and push. Back it up; nothing in it can be rebuilt. */
	database: path.join(root.data, 'papaya-sync.db'),
})

export type Files = ReturnType<typeof files>
