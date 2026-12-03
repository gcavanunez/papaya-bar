import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Cause, Console, Effect, Layer, Option } from 'effect'
import { Argument, CliError, Command, Flag } from 'effect/cli'
import * as Accounts from './accounts'
import { readConfig, readIfExists, resolve, updateConfig, type ServiceConfig } from './config'
import * as Email from './email'
import * as Log from './log'
import { isTrustedProxy, parseRange } from './network'
import * as Paths from './paths'
import * as Pushes from './pushes'
import * as SqlBun from './sql-bun'
import { checkoutRoot, currentCommit, git, run, tail } from './update'
import { folderAssets } from './web/assets-fs'
import { VERSION } from './version'

/**
 * papaya-sync's command line, on the machine the service runs on. `serve` runs the service;
 * `users` and `browsers` change the database directly (it's safe while the service runs),
 * so there is no admin password and nothing to manage through the network.
 */

const UNIT = 'papaya-sync.service'
const print = (line: string) => Console.log(line)
const dim = (text: string) => (process.stdout.isTTY ? `\x1b[2m${text}\x1b[22m` : text)

const files = () => Paths.files()
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Accounts and pushes on the database, for the admin commands (they send no email) */
const adminLayer = () =>
	Layer.mergeAll(Accounts.layer(), Pushes.layer()).pipe(
		Layer.provide(Email.layer({})),
		Layer.provide(SqlBun.layer(files().database)),
	)

const admin = <A, E>(work: Effect.Effect<A, E, Accounts.Service | Pushes.Service>) =>
	work.pipe(Effect.provide(adminLayer()))

const ago = (iso: string) => {
	const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000)
	if (minutes < 1) return 'just now'
	if (minutes < 60) return `${minutes} min ago`
	if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`
	return `${Math.round(minutes / 1440)} days ago`
}

// ==================== serve ====================

const serve = Command.make(
	'serve',
	{
		service: Flag.Boolean('service').pipe(
			Flag.withDefault(false),
			Flag.withDescription(
				'Run as the background service: write the registration file `service status` reads',
			),
		),
		hostname: Flag.String('hostname').pipe(
			Flag.optional,
			Flag.withDescription('Interface to listen on'),
		),
		port: Flag.Int('port').pipe(Flag.optional, Flag.withDescription('Port to listen on')),
	},
	(input) =>
		Effect.gen(function* () {
			const paths = files()
			const config = resolve(yield* Effect.promise(() => readConfig(paths)))
			const Server = yield* Effect.promise(() => import('./server'))
			yield* Server.run({
				database: paths.database,
				hostname: Option.getOrElse(input.hostname, () => config.hostname),
				port: Option.getOrElse(input.port, () => config.port),
				remote: config.remote,
				trustedProxies: config.trustedProxies,
				email: {
					from: config.emailFrom,
					resendApiKey: config.resendApiKey,
					// Development and tests: sign-in codes land in this file instead of anyone's inbox
					outbox: process.env.PAPAYA_SYNC_EMAIL_OUTBOX,
				},
				version: VERSION,
				commit: currentCommit(),
				registration: input.service ? paths.registration : undefined,
				assets: folderAssets(config.webRoot),
			}).pipe(Effect.scoped)
		}),
).pipe(Command.withDescription('Run papaya-sync in the foreground'))

// ==================== users ====================

const usersList = Command.make('list', {}, () =>
	admin(
		Effect.gen(function* () {
			const users = yield* (yield* Accounts.Service).users
			if (!users.length)
				return yield* print(dim('nobody yet; add someone: papaya-sync users add <email>'))
			for (const user of users)
				yield* print(
					`${user.email}  ${dim(user.removed ? `removed ${user.removed.slice(0, 10)}` : `since ${user.created.slice(0, 10)}`)}`,
				)
		}),
	),
).pipe(Command.withDescription('Who can sign in'))

const usersAdd = Command.make('add', { email: Argument.String('email') }, (input) =>
	admin(
		Effect.gen(function* () {
			const user = yield* (yield* Accounts.Service).addUser(input.email)
			yield* print(`${user.email} can sign in`)
		}),
	),
).pipe(Command.withDescription('Let someone sign in with a code emailed to them'))

const usersRemove = Command.make('remove', { email: Argument.String('email') }, (input) =>
	admin(
		Effect.gen(function* () {
			const { removed, signedOut } = yield* (yield* Accounts.Service).removeUser(input.email)
			yield* print(
				removed
					? `${input.email} can't sign in any more; ${signedOut} browser(s) signed out. Their pushes are kept: adding them again brings them back.`
					: `${input.email} wasn't on the list`,
			)
		}),
	),
).pipe(
	Command.withDescription(
		'Stop someone signing in and sign out their browsers (their pushes stay)',
	),
)

const users = Command.make('users').pipe(
	Command.withDescription('Who can sign in'),
	Command.withSubcommands([usersList, usersAdd, usersRemove]),
)

// ==================== browsers ====================

const userFlag = Flag.String('user').pipe(
	Flag.optional,
	Flag.withDescription('Whose browsers (not needed when only one person can sign in)'),
)

/** The person named, or the only one there is */
const whose = (user: Option.Option<string>) =>
	Effect.gen(function* () {
		const accounts = yield* Accounts.Service
		if (Option.isSome(user)) {
			const found = yield* accounts.findUser(user.value)
			if (!found) return yield* Effect.fail(new Error(`${user.value} isn't on the list`))
			return found
		}
		const list = (yield* accounts.users).filter((u) => !u.removed)
		if (list.length === 1) return (yield* accounts.findUser(list[0]!.email))!
		return yield* Effect.fail(
			new Error(
				list.length
					? 'Say whose, with --user <email>'
					: 'Nobody can sign in yet: papaya-sync users add <email>',
			),
		)
	})

const browsersList = Command.make('list', { user: userFlag }, (input) =>
	admin(
		Effect.gen(function* () {
			const user = yield* whose(input.user)
			const browsers = yield* (yield* Pushes.Service).browsers(user.id)
			if (!browsers.length)
				return yield* print(dim(`${user.email} hasn't signed in from any browser yet`))
			for (const browser of browsers) {
				const head = browser.head
				yield* print(`${browser.name}  ${dim(browser.id)}`)
				yield* print(
					dim(
						`  ${browser.signedOut ? `signed out ${ago(browser.signedOut)}` : `seen ${ago(browser.lastSeen)}`}  ·  ${head ? `pushed ${ago(head.at)} (#${head.seq}: ${plural(head.sessions, 'session')}, ${plural(head.tabs, 'tab')})` : 'never pushed'}`,
					),
				)
			}
		}),
	),
).pipe(Command.withDescription("Someone's browsers, and when each last pushed"))

const browsersRevoke = Command.make(
	'revoke',
	{ id: Argument.String('id'), user: userFlag },
	(input) =>
		admin(
			Effect.gen(function* () {
				const user = yield* whose(input.user)
				const revoked = yield* (yield* Accounts.Service).revokeBrowser(user.id, input.id)
				yield* print(
					revoked
						? `${input.id} is signed out; it can't push or read until it signs in again. Its pushes stay.`
						: `${input.id} isn't a signed-in browser of ${user.email}`,
				)
			}),
		),
).pipe(Command.withDescription('Sign a browser out, at once'))

const browsers = Command.make('browsers').pipe(
	Command.withDescription('The browsers people signed in from'),
	Command.withSubcommands([browsersList, browsersRevoke]),
)

// ==================== service ====================

const systemdAvailable = () => spawnSync('systemctl', ['--user', '--version']).status === 0
const systemdActive = () =>
	systemdAvailable() &&
	spawnSync('systemctl', ['--user', 'is-active', '--quiet', UNIT]).status === 0

const systemctl = (...args: string[]) => {
	const result = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8' })
	if (result.status !== 0)
		throw new Error(result.stderr.trim() || `systemctl ${args.join(' ')} failed`)
}

/** A changed setting takes effect when the service starts again */
const applied = Effect.gen(function* () {
	if (systemdActive()) {
		yield* Effect.try(() => systemctl('restart', UNIT))
		yield* print(dim(`restarted ${UNIT}`))
	} else yield* print(dim('takes effect the next time papaya-sync serve starts'))
})

interface Registration {
	readonly url: string
	readonly pid: number
	readonly version: string
	readonly commit?: string
}

/** What the running service wrote about itself, if it runs as the service */
const readRegistration = () =>
	Effect.promise(async () => {
		const raw = await readIfExists(files().registration)
		return raw ? (JSON.parse(raw) as Registration) : undefined
	})

const answers = (registration: Registration | undefined) =>
	registration
		? Effect.promise(() =>
				fetch(`${registration.url}/api/info`, { signal: AbortSignal.timeout(2000) })
					.then((r) => r.ok)
					.catch(() => false),
			)
		: Effect.succeed(false)

const status = Command.make('status', {}, () =>
	Effect.gen(function* () {
		const paths = files()
		const config = resolve(yield* Effect.promise(() => readConfig(paths)))
		const registration = yield* readRegistration()
		const answer = yield* answers(registration)
		yield* print(
			answer
				? `running at ${registration!.url}  ${dim(`pid ${registration!.pid}  v${registration!.version}${registration!.commit ? ` · ${registration!.commit}` : ''}  ${systemdActive() ? `systemd ${UNIT}` : 'not under systemd'}`)}`
				: registration
					? `not answering (pid ${registration.pid} registered); restart it`
					: 'stopped',
		)
		yield* print(
			dim(
				`listens on ${config.hostname}:${config.port}  ·  ${config.remote === 'tailnet' ? 'this machine and the tailnet' : 'this machine only'}${config.trustedProxies.length ? `  ·  trusts ${config.trustedProxies.join(', ')}` : ''}`,
			),
		)
		const built = existsSync(path.join(config.webRoot, 'web.html'))
		yield* print(
			dim(
				`dashboard: ${built ? `the app, from ${config.webRoot}` : `not built (nothing in ${config.webRoot}; pnpm --filter extension build:web)`}`,
			),
		)
		yield* print(
			dim(
				`public address ${config.publicUrl ?? '(none set)'}  ·  email ${config.emailFrom && config.resendApiKey ? `from ${config.emailFrom}` : "isn't set up"}`,
			),
		)
		if (existsSync(paths.database)) {
			const counts = yield* admin(
				Effect.sync(() => {
					const sql = SqlBun.openSql(paths.database)
					try {
						const count = (table: string, where = '') =>
							sql.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} ${where}`)
								?.n ?? 0
						return {
							users: count('user', 'WHERE removed IS NULL'),
							browsers: count('browser', 'WHERE token_hash IS NOT NULL'),
							pushes: count('push'),
							entries: count('entry'),
						}
					} finally {
						sql.close()
					}
				}),
			)
			const megabytes = (statSync(paths.database).size / 1e6).toFixed(1)
			yield* print(
				dim(
					`${plural(counts.users, 'person', 'people')} · ${plural(counts.browsers, 'signed-in browser')} · ${plural(counts.pushes, 'push', 'pushes')} · ${plural(counts.entries, 'saved tabs entry', 'saved tabs entries')} · ${megabytes} MB in ${paths.database}`,
				),
			)
		}
	}),
).pipe(Command.withDescription('Whether papaya-sync is running, where, and what it holds'))

const linked = () => path.join(os.homedir(), '.bun', 'bin', 'papaya-sync')
const unitDir = () =>
	path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user')

const install = Command.make('install', {}, () =>
	Effect.gen(function* () {
		if (!systemdAvailable())
			return yield* Effect.fail(new Error("systemd isn't available on this machine"))
		if (!existsSync(linked()))
			return yield* Effect.fail(
				new Error(
					`papaya-sync isn't at ${linked()}; from the checkout: cd packages/sync && bun link`,
				),
			)
		const source = fileURLToPath(new URL('../systemd/papaya-sync.service', import.meta.url))
		yield* Effect.promise(async () => {
			await mkdir(unitDir(), { recursive: true })
			await copyFile(source, path.join(unitDir(), UNIT))
		})
		yield* Effect.try(() => {
			systemctl('daemon-reload')
			systemctl('enable', '--now', UNIT)
		})
		yield* print(`papaya-sync runs under systemd (${UNIT}), now and at boot`)
		yield* print(
			dim('at boot even before you sign in, if lingering is on: loginctl enable-linger'),
		)
	}),
).pipe(
	Command.withDescription('Run papaya-sync under systemd (a user unit), started now and at boot'),
)

const uninstall = Command.make('uninstall', {}, () =>
	Effect.gen(function* () {
		yield* Effect.try(() => systemctl('disable', '--now', UNIT)).pipe(Effect.ignore)
		yield* Effect.promise(() => rm(path.join(unitDir(), UNIT), { force: true }))
		yield* Effect.try(() => systemctl('daemon-reload')).pipe(Effect.ignore)
		yield* print('papaya-sync no longer runs under systemd')
	}),
).pipe(Command.withDescription('Stop running papaya-sync under systemd'))

const update = Command.make(
	'update',
	{
		force: Flag.Boolean('force').pipe(
			Flag.withDefault(false),
			Flag.withDescription('Install, build and restart even with nothing new to pull'),
		),
	},
	(input) =>
		Effect.gen(function* () {
			const root = checkoutRoot()
			const step = (what: string, command: string, args: string[]) => {
				const ran = run(command, args, root)
				return ran.ok
					? Effect.void
					: Effect.fail(
							new Error(
								`${what} failed; papaya-sync still runs what it ran before.\n${tail(ran.output)}`,
							),
						)
			}
			const before = currentCommit()
			if (!before)
				return yield* Effect.fail(
					new Error(`papaya-sync isn't running from a git checkout (${root})`),
				)
			const changed = git('status', '--porcelain', '--untracked-files=no').output
			if (changed)
				return yield* Effect.fail(
					new Error(
						`The checkout has changes of its own; commit or drop them first:\n${changed}`,
					),
				)

			const branch = git('rev-parse', '--abbrev-ref', 'HEAD').output
			yield* print(dim(`pulling ${branch} into ${root}`))
			yield* step('git pull', 'git', ['pull', '--ff-only', '--quiet'])
			const after = currentCommit()!
			const running = yield* readRegistration()
			if (before === after) {
				const current = running?.commit === after && (yield* answers(running))
				if (current && !input.force)
					return yield* print(`already up to date: papaya-sync runs ${after}`)
				yield* print(`nothing new to pull (${after})`)
			} else {
				yield* print(`${before} → ${after}`)
				const log = git('log', '--format=%h %s', `${before}..${after}`).output.split('\n')
				for (const line of log.slice(0, 15)) yield* print(dim(`  ${line}`))
				if (log.length > 15) yield* print(dim(`  …and ${log.length - 15} more`))
			}

			yield* print(dim('installing (pnpm install)'))
			yield* step('Installing', 'pnpm', ['install', '--frozen-lockfile'])
			yield* print(dim('building the dashboard (pnpm --filter extension build:web)'))
			yield* step('Building the dashboard', 'pnpm', ['--filter', 'extension', 'build:web'])

			if (!systemdActive())
				return yield* print(
					`updated to ${after}; the dashboard is live, and papaya-sync runs it once restarted (not under systemd here)`,
				)
			yield* Effect.try(() => systemctl('restart', UNIT))
			// Up again: the new process wrote its registration, at this commit, and answers
			for (let i = 0; i < 60; i++) {
				yield* Effect.sleep('500 millis')
				const now = yield* readRegistration()
				if (
					now &&
					now.pid !== running?.pid &&
					now.commit === after &&
					(yield* answers(now))
				)
					return yield* print(`papaya-sync runs ${after}  ${dim(`pid ${now.pid}`)}`)
			}
			return yield* Effect.fail(
				new Error(
					`Restarted ${UNIT}, but it isn't answering at ${after}; see journalctl --user -u papaya-sync`,
				),
			)
		}),
).pipe(
	Command.withDescription(
		"Update to the latest of this checkout's branch: pull, install, build the dashboard, restart",
	),
)

const set = (patch: Partial<ServiceConfig>) => Effect.promise(() => updateConfig(files(), patch))

const remote = Command.make(
	'remote',
	{
		policy: Argument.Literals('policy', ['none', 'tailnet']).pipe(
			Argument.withDescription(
				'none: this machine only; tailnet: also your Tailscale devices',
			),
		),
	},
	(input) =>
		Effect.gen(function* () {
			yield* set({ remote: input.policy })
			yield* print(
				input.policy === 'tailnet' ? 'this machine and your tailnet' : 'this machine only',
			)
			yield* applied
		}),
).pipe(Command.withDescription('Who may connect: this machine only, or your tailnet too'))

const proxies = Command.make(
	'proxies',
	{
		ranges: Argument.String('range').pipe(
			Argument.variadic(),
			Argument.withDescription(
				'Proxy addresses or IPv4 ranges, e.g. 172.19.255.250 (replaces the list)',
			),
		),
		clear: Flag.Boolean('clear').pipe(
			Flag.withDefault(false),
			Flag.withDescription('Trust no proxy'),
		),
	},
	(input) =>
		Effect.gen(function* () {
			const ranges = input.clear ? [] : [...input.ranges]
			const bad = ranges.find((range) => !parseRange(range))
			if (bad) return yield* Effect.fail(new Error(`Not an address or IPv4 range: ${bad}`))
			const proxied = ranges.flatMap((range) => parseRange(range) ?? [])
			if (
				['127.0.0.1', '::1'].some((a) =>
					isTrustedProxy(a, { remote: 'none', proxies: proxied }),
				)
			)
				return yield* Effect.fail(
					new Error(
						"Don't trust this machine's own loopback address as a proxy: any local program could then claim to be anyone. Trust the proxy's own address (Caddy in Docker: 172.19.255.250).",
					),
				)
			yield* set({ trustedProxies: ranges.length ? ranges : undefined })
			yield* print(
				ranges.length
					? `trusts ${ranges.join(', ')} to name the client`
					: 'trusts no proxy',
			)
			yield* applied
		}),
).pipe(Command.withDescription("Which reverse proxies' X-Forwarded-For to believe"))

const url = Command.make(
	'url',
	{
		url: Argument.String('url').pipe(
			Argument.withDescription('e.g. https://papaya.nucliuz.com'),
		),
	},
	(input) =>
		Effect.gen(function* () {
			const origin = yield* Effect.try({
				try: () => new URL(input.url).origin,
				catch: () => new Error(`Not a web address: ${input.url}`),
			})
			yield* set({ publicUrl: origin })
			yield* print(`browsers reach papaya-sync at ${origin}`)
		}),
).pipe(Command.withDescription('Where your browsers reach papaya-sync (what you type in Papaya)'))

const email = Command.make(
	'email',
	{
		from: Flag.String('from').pipe(
			Flag.withDescription(
				'Sender on a domain verified in Resend, e.g. "Papaya <papaya@resend.nucliuz.com>"',
			),
		),
		keyFrom: Flag.String('key-from').pipe(
			Flag.withDescription(
				"A file holding the Resend API key: the key alone, or JSON with a resendApiKey field; - for stdin",
			),
		),
	},
	(input) =>
		Effect.gen(function* () {
			const raw = yield* Effect.promise(() =>
				input.keyFrom === '-' ? Bun.stdin.text() : readFile(input.keyFrom, 'utf8'),
			)
			let key = raw.trim()
			try {
				const parsed = JSON.parse(key) as { resendApiKey?: unknown }
				if (typeof parsed?.resendApiKey === 'string') key = parsed.resendApiKey
			} catch {
				// The key alone
			}
			if (!/^re_[A-Za-z0-9_]+$/.test(key))
				return yield* Effect.fail(
					new Error("That doesn't look like a Resend API key (re_…)"),
				)
			yield* set({ emailFrom: input.from, resendApiKey: key })
			yield* print(`sign-in codes come from ${input.from}`)
			yield* applied
		}),
).pipe(
	Command.withDescription(
		'How sign-in codes are sent (Resend); the key is kept in service.json, 0600',
	),
)

const service = Command.make('service').pipe(
	Command.withDescription('The background service on this machine'),
	Command.withSubcommands([status, update, install, uninstall, remote, proxies, url, email]),
)

// ==================== root ====================

export const root = Command.make('papaya-sync').pipe(
	Command.withDescription(
		"Where each of your browsers pushes its Papaya library, and looks at the others'",
	),
	Command.withSubcommands([serve, users, browsers, service]),
)

/**
 * One line on stderr and exit status 1 for expected failures, instead of a stack trace.
 * Argument errors are already printed with the help.
 */
export const program = Effect.suspend(() => {
	// The database (and its -wal/-shm files) and the config: whichever command makes them
	// first, nobody else on the machine reads them
	process.umask(0o077)
	Log.setQuiet(process.argv[2] !== 'serve')
	return Command.run(root, { version: VERSION })
}).pipe(
	Effect.catchCause((cause) => {
		if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
		const error = Cause.squash(cause)
		return Effect.sync(() => {
			if (!CliError.isCliError(error))
				process.stderr.write(
					`papaya-sync: ${error instanceof Error ? error.message : String(error)}\n`,
				)
			process.exitCode = 1
		})
	}),
)
