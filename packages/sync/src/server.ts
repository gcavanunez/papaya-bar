import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { Effect, Layer, Schema } from 'effect'
import * as Accounts from './accounts'
import { writePrivateJson } from './config'
import * as Email from './email'
import { makeHandler } from './http'
import { LIVE_SOCKET_PATH, createLive } from './live'
import type { WebAssets } from './web/assets'
import * as Log from './log'
import { allowedPeer, clientAddress, isTrustedProxy, parseRange, type Range } from './network'
import * as Pushes from './pushes'
import * as SqlBun from './sql-bun'

export interface Options {
	readonly database: string
	readonly hostname: string
	readonly port: number
	readonly remote: 'none' | 'tailnet'
	readonly trustedProxies: ReadonlyArray<string>
	readonly email: Email.Options
	readonly version: string
	/** The checkout's commit, for `service status` to show what runs */
	readonly commit?: string | undefined
	/** The dashboard app's build; without it the dashboard says it isn't built */
	readonly assets?: WebAssets | undefined
	/** As the service: write the registration file `papaya-sync service status` reads */
	readonly registration?: string | undefined
	/** Called once listening, with the address (tests use port 0 and read it here) */
	readonly onReady?: ((url: string) => void) | undefined
	readonly now?: () => number
}

export class CannotListen extends Schema.TaggedError<CannotListen>()('CannotListen', {
	message: Schema.String,
}) {}

const forbidden = () =>
	new Response(JSON.stringify({ _tag: 'Forbidden', message: 'Not allowed from this network' }), {
		status: 403,
		headers: { 'content-type': 'application/json; charset=utf-8' },
	})

/** Remove the registration file only if it still describes this process */
const removeRegistration = (file: string, id: string) =>
	Effect.promise(async () => {
		const raw = await readFile(file, 'utf8').catch(() => undefined)
		try {
			if (raw === undefined || (JSON.parse(raw) as { id?: unknown }).id !== id) return
		} catch {
			return
		}
		await rm(file, { force: true })
	})

/** The services the API needs, on one database */
export const appLayer = (options: Pick<Options, 'database' | 'email' | 'now'>) =>
	Layer.mergeAll(Accounts.layer({ now: options.now }), Pushes.layer({ now: options.now })).pipe(
		Layer.provide(Email.layer(options.email)),
		Layer.provide(SqlBun.layer(options.database)),
	)

/** Listen until interrupted (Ctrl-C, or systemd stopping the unit) */
export const run = (options: Options) =>
	Effect.gen(function* () {
		const proxies: Range[] = []
		for (const entry of options.trustedProxies) {
			const range = parseRange(entry)
			if (range) proxies.push(range)
			else
				Log.warn('ignoring a trusted proxy that is not an address or range', {
					range: entry,
				})
		}
		const policy = { remote: options.remote, proxies }
		const services = yield* Layer.build(appLayer(options))
		const live = yield* Effect.acquireRelease(
			Effect.sync(() => createLive({ database: options.database, now: options.now })),
			(live) => Effect.promise(() => live.destroy()),
		)
		const { handle } = yield* Effect.acquireRelease(
			Effect.sync(() =>
				makeHandler({ services, version: options.version, assets: options.assets, live }),
			),
			(handler) => Effect.promise(() => handler.dispose()),
		)

		const server = yield* Effect.acquireRelease(
			Effect.try({
				try: () =>
					Bun.serve({
						hostname: options.hostname,
						port: options.port,
						maxRequestBodySize: 16 * 1024 * 1024,
						fetch(request, server) {
							const peer = server.requestIP(request)?.address
							const client = clientAddress(
								peer,
								request.headers.get('x-forwarded-for'),
								policy,
							)
							if (!allowedPeer(client, policy)) return forbidden()
							// Only the trusted proxy says whether the browser used HTTPS
							const secure =
								isTrustedProxy(peer, policy) &&
								request.headers.get('x-forwarded-proto') === 'https'
							// A live library's WebSocket, opened with a ticket from the API
							if (new URL(request.url).pathname === LIVE_SOCKET_PATH)
								return live.upgrade(request, server)
							return handle(request, { client, secure })
						},
						websocket: live.websocket,
					}),
				catch: (error) =>
					new CannotListen({
						message:
							(error as { code?: string }).code === 'EADDRINUSE'
								? `Port ${options.port} is already in use (is papaya-sync already running?)`
								: `Couldn't listen on ${options.hostname}:${options.port}: ${String(error)}`,
					}),
			}),
			(server) => Effect.promise(() => server.stop(true)),
		)
		const url = `http://${options.hostname === '0.0.0.0' ? '127.0.0.1' : options.hostname}:${server.port}`

		if (options.registration) {
			const id = randomUUID()
			const file = options.registration
			yield* Effect.promise(() =>
				writePrivateJson(file, {
					id,
					version: options.version,
					commit: options.commit,
					url,
					pid: process.pid,
					started: new Date().toISOString(),
				}),
			)
			yield* Effect.addFinalizer(() => removeRegistration(file, id))
		}

		Log.info('papaya-sync ready', { url, remote: options.remote, version: options.version })
		options.onReady?.(url)
		return yield* Effect.never
	})
