import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The checkout papaya-sync runs from, and running commands in it: what `service update`
 * does (pull, install, build the dashboard) and what the service says it runs (its commit).
 */

/** The repository holding packages/sync: where `bun link` points the command */
export const checkoutRoot = () => path.resolve(fileURLToPath(new URL('../../..', import.meta.url)))

/**
 * Where the steps find their tools: mise's shims (where mise installs pnpm and node) and Bun's, as
 * the systemd unit has them, whether this runs from a login shell, ssh or the unit.
 */
const toolPath = () =>
	[
		path.join(os.homedir(), '.local', 'share', 'mise', 'shims'),
		path.join(os.homedir(), '.bun', 'bin'),
		process.env.PATH,
	]
		.filter(Boolean)
		.join(path.delimiter)

export interface Ran {
	readonly ok: boolean
	/** What it printed, stdout and stderr together */
	readonly output: string
}

/** Run a command in the checkout and wait for it; never throws */
export function run(command: string, args: ReadonlyArray<string>, cwd = checkoutRoot()): Ran {
	const PATH = toolPath()
	const found = Bun.which(command, { PATH })
	if (!found) return { ok: false, output: `${command} isn't installed (looked in ${PATH})` }
	const result = spawnSync(found, args, {
		cwd,
		env: { ...process.env, PATH },
		encoding: 'utf8',
		maxBuffer: 64 * 1024 * 1024,
	})
	return {
		ok: result.status === 0,
		output: [result.stdout, result.stderr, result.error?.message]
			.filter(Boolean)
			.join('\n')
			.trimEnd(),
	}
}

export const git = (...args: string[]) => run('git', args)

/** The commit the checkout is at (short), or undefined outside a git checkout */
export function currentCommit(): string | undefined {
	const head = git('rev-parse', '--short', 'HEAD')
	return head.ok ? head.output : undefined
}

/** The last lines of a step's output, for saying why it failed */
export const tail = (output: string, lines = 25) => output.split('\n').slice(-lines).join('\n')
