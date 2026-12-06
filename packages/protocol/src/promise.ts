/**
 * papaya-sync's API as promises, as Papaya calls it: from the extension's pages to sign in
 * and list your browsers, from its background worker to push, and from the dashboard. Each
 * method is one call on the client made from the contract (client.ts), so paths, inputs and
 * answers all come from there, and answers are checked as they arrive. Requests carry the browser's own token
 * (pb_…) once it has one; the dashboard's carry its cookie instead.
 */
import * as Client from './client'
import type { ApiError } from './errors'
import type { BrowserInfo, PushInfo, PushInput } from './schema'
import { Cause, Effect, Exit, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'

export type { BrowserInfo, PushInfo }
export type PushRequest = PushInput

/**
 * What papaya-sync answered instead, or `Offline` when it couldn't be reached. `tag` is the
 * server's error (StalePush, MissingEntries, Unauthorized, CodeRejected…), `body` its own
 * fields (a StalePush's `head`, a CodeRejected's `final`); the message is written for the
 * person.
 */
export class SyncApiError extends Error {
	constructor(
		readonly status: number,
		readonly tag: string,
		message: string,
		readonly body: Record<string, unknown> = {},
	) {
		super(message)
		this.name = 'SyncApiError'
	}
}

/**
 * The server's address as typed, made whole: `sync.example.com` is https, a bare
 * localhost or 127.0.0.1 is http; anything after the host is dropped.
 */
export function normalizeServer(input: string): string {
	const text = input.trim()
	if (!text) throw new Error('Enter the address of your papaya-sync')
	const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)
	const withScheme = /^[a-z]+:\/\//i.test(text) ? text : `${local ? 'http' : 'https'}://${text}`
	let url: URL
	try {
		url = new URL(withScheme)
	} catch {
		throw new Error(`“${text}” isn't a web address`)
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:')
		throw new Error(`“${text}” isn't a web address`)
	return url.origin
}

export type Fetch = typeof fetch

/** Where to open a live library's WebSocket: a ticket's path, on the same server */
export const liveSocketUrl = (server: string, path: string) =>
	`${server.replace(/^http/, 'ws')}${path}`

/** The API's errors, by tag, with their status */
const STATUS: Record<ApiError['_tag'], number> = {
	InvalidInput: 400,
	CodeRejected: 400,
	Unauthorized: 401,
	Forbidden: 403,
	NotFound: 404,
	StalePush: 409,
	MissingEntries: 409,
	TooLarge: 413,
	TooManyRequests: 429,
	EmailError: 502,
}

const isApiError = (error: unknown): error is ApiError =>
	typeof error === 'object' && error !== null && (error as { _tag?: string })._tag! in STATUS

/** Why a call failed, as a SyncApiError the pages can show */
function failure(error: unknown, host: string): SyncApiError {
	if (isApiError(error)) {
		const fields = Object.fromEntries(
			Object.entries(error).filter(
				([key]) => !['_tag', 'name', 'stack', 'cause'].includes(key),
			),
		)
		return new SyncApiError(STATUS[error._tag], error._tag, error.message, fields)
	}
	const tagged = error as {
		_tag?: string
		reason?: { _tag?: string }
		response?: { status: number }
	}
	if (tagged?._tag === 'TimeoutError')
		return new SyncApiError(0, 'Offline', `Couldn't reach ${host} in time`)
	if (tagged?._tag === 'HttpClientError') {
		const status = tagged.response?.status
		if (!status) return new SyncApiError(0, 'Offline', `Couldn't reach ${host}`)
		// Not one of papaya-sync's answers: a proxy's page, say
		return new SyncApiError(
			status,
			`Http${status}`,
			status === 403
				? `${host} only answers devices on your tailnet`
				: `${host} answered ${status}`,
		)
	}
	if (Schema.isSchemaError(error))
		return new SyncApiError(
			0,
			'Unexpected',
			`${host} answered something this Papaya doesn't understand; is one of them out of date?`,
		)
	return new SyncApiError(0, 'Unexpected', error instanceof Error ? error.message : String(error))
}

export function syncApi(server: string, token = '', fetchImpl: Fetch = fetch) {
	const host = (() => {
		try {
			return new URL(server).host
		} catch {
			return server
		}
	})()
	const api = Effect.runSync(Client.make({ url: server, token }))

	/** One call: as a promise, given up after a minute, rejecting with a SyncApiError */
	async function run<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
		const exit = await Effect.runPromiseExit(
			effect.pipe(
				Effect.timeout('60 seconds'),
				Effect.provideService(FetchHttpClient.Fetch, fetchImpl),
			),
		)
		if (Exit.isSuccess(exit)) return exit.value
		throw failure(Cause.squash(exit.cause), host)
	}

	return {
		server,
		info: () => run(api.server['server.info']()),

		// ---------- A browser signing in, for its token ----------
		requestCode: (email: string, browserName: string) =>
			run(api.auth['auth.code']({ payload: { email, browser: { name: browserName } } })),
		verify: (pending: string, code: string, browser: { id: string; name: string }) =>
			run(api.auth['auth.verify']({ payload: { pending, code, browser } })),
		me: () => run(api.auth['auth.status']()),
		signOut: () => run(api.auth['auth.signOut']()),

		// ---------- The dashboard signing in, for its cookie ----------
		webCode: (email: string) => run(api.web['web.code']({ payload: { email } })),
		webVerify: (code: string) => run(api.web['web.verify']({ payload: { code } })),
		webSignOut: () => run(api.web['web.signOut']()),

		// ---------- Your browsers and their pushes ----------
		browsers: () => run(api.browsers['browsers.list']()),
		revoke: (browserId: string) =>
			run(api.browsers['browsers.revoke']({ params: { id: browserId } })),
		history: (browserId: string) =>
			run(api.browsers['browsers.pushes']({ params: { id: browserId }, query: {} })),
		read: (pushId: string) => run(api.pushes['pushes.read']({ params: { id: pushId } })),
		commit: (push: PushRequest) => run(api.pushes['pushes.commit']({ payload: push })),

		// ---------- Saved tabs ----------
		missing: (ids: ReadonlyArray<string>) =>
			run(api.entries['entries.missing']({ payload: { ids } })),
		upload: (entries: Record<string, unknown>) =>
			run(
				api.entries['entries.upload']({
					payload: { entries: entries as Record<string, Schema.Json> },
				}),
			),
		/** Saved tabs as stored: a session's or checkpoint's content, for the library to read */
		readEntries: (
			ids: ReadonlyArray<string>,
		): Promise<{
			readonly entries: Readonly<Record<string, unknown>>
			readonly missing: ReadonlyArray<string>
		}> => run(api.entries['entries.read']({ payload: { ids } })),

		// ---------- Live libraries ----------
		/** Leave to open a browser's live library once (liveSocketUrl), within a minute */
		liveTicket: (browserId: string) =>
			run(api.live['live.ticket']({ payload: { browser: browserId } })),
	}
}

export type SyncApi = ReturnType<typeof syncApi>
