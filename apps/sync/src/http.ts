import { Effect, Schema } from 'effect'
import * as Accounts from './accounts'
import {
	InvalidInput,
	NotFound,
	TooLarge,
	TooManyRequests,
	Unauthorized,
	type ApiError,
} from './errors'
import { rateLimiter } from './limits'
import * as Log from './log'
import * as Pushes from './pushes'
import type { WebAssets } from './web/assets'
import { crossSite, originOf, readCookie } from './web/cookies'
import { makeWeb } from './web/web'

/**
 * The service's API, as a plain `Request → Response` function: Bun.serve runs it at home,
 * and a Cloudflare Worker could run it as it is. Every route but asking for a code, typing
 * it and /api/info needs `Authorization: Bearer pb_…`, the browser's own token.
 *
 * Browsers call it from Papaya's extension pages and worker, from a chrome-extension://
 * origin. Nothing is a cookie, so any origin may call it (CORS `*`): without a token a
 * request can only ask for a code.
 */

/** A request's body, at most: the extension uploads saved tabs in batches below this */
export const BODY_LIMIT = 8 * 1024 * 1024

export interface RequestInfo {
	/** The address the request came from, as the network rule saw it; rate limits key on it */
	readonly client: string | undefined
	/** Reached over HTTPS, as said by a trusted proxy */
	readonly secure: boolean
	readonly version: string
}

type Services = Accounts.Service | Pushes.Service

const MINUTE = 60_000

const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
	'access-control-allow-headers': 'authorization, content-type',
	'access-control-max-age': '600',
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			...CORS,
		},
	})

const STATUS: Record<ApiError['_tag'], number> = {
	InvalidInput: 400,
	CodeRejected: 400,
	Unauthorized: 401,
	NotFound: 404,
	StalePush: 409,
	MissingEntries: 409,
	TooLarge: 413,
	TooManyRequests: 429,
	EmailError: 502,
}

/** `{ error: tag, message, …the error's own fields }` with the error's status */
function errorResponse(error: ApiError): Response {
	const { _tag, ...fields } = error as ApiError & Record<string, unknown>
	const extra = Object.fromEntries(
		Object.entries(fields).filter(([key]) => !['name', 'stack', 'cause'].includes(key)),
	)
	return json({ error: _tag, ...extra, message: error.message }, STATUS[_tag])
}

const decode =
	<S extends Schema.Constraint>(schema: S) =>
	(value: unknown) =>
		Schema.decodeUnknownEffect(schema)(value).pipe(
			Effect.mapError((error) => new InvalidInput({ message: error.message })),
		) as Effect.Effect<S['Type'], InvalidInput>

const CodeRequest = Schema.Struct({
	email: Schema.String,
	browser: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
})

const VerifyRequest = Schema.Struct({
	pending: Schema.String,
	code: Schema.String,
	browser: Schema.Struct({ id: Schema.String, name: Schema.String }),
})

const IdsRequest = Schema.Struct({ ids: Schema.Array(Schema.Unknown) })
const EntriesUpload = Schema.Struct({ entries: Schema.Record(Schema.String, Schema.Unknown) })

const PushRequest = Schema.Struct({
	parent: Schema.NullOr(Schema.String),
	name: Schema.String,
	epoch: Schema.String,
	revision: Schema.Int,
	schemaVersion: Schema.Int,
	openSessionId: Schema.String,
	entries: Schema.Array(Schema.String),
	index: Schema.Struct({
		tables: Schema.Record(
			Schema.String,
			Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown)),
		),
		values: Schema.Record(Schema.String, Schema.Unknown),
	}),
})

interface Context {
	readonly request: Request
	readonly url: URL
	readonly params: ReadonlyArray<string>
	readonly info: RequestInfo
	readonly caller: Accounts.Caller | undefined
}

type Handler = (context: Context) => Effect.Effect<unknown, ApiError, Services>

interface Route {
	readonly method: string
	readonly pattern: RegExp
	/** Anyone may call it, without a token */
	readonly open?: boolean
	/** The dashboard may call it too, signed in by its cookie rather than a browser's token */
	readonly web?: boolean
	/** 201 instead of 200 */
	readonly created?: boolean
	readonly handler: Handler
}

/** The request's JSON body, refused past BODY_LIMIT */
const body = (request: Request) =>
	Effect.gen(function* () {
		if (Number(request.headers.get('content-length')) > BODY_LIMIT)
			return yield* new TooLarge({
				message: 'The request is over 8 MB; send it in smaller batches',
			})
		const text = yield* Effect.promise(() => request.text())
		if (text.length > BODY_LIMIT)
			return yield* new TooLarge({
				message: 'The request is over 8 MB; send it in smaller batches',
			})
		try {
			return JSON.parse(text) as unknown
		} catch {
			return yield* new InvalidInput({ message: "The request body isn't JSON" })
		}
	})

const callerOf = (context: Context) =>
	context.caller
		? Effect.succeed(context.caller)
		: Effect.die(new Error('A route needing a token ran without one'))

export function makeHandler(options: { assets?: WebAssets | undefined } = {}) {
	const limit = rateLimiter()
	const throttle = (context: Context, kind: string, max: number, windowMs: number) =>
		limit(`${kind}:${context.info.client ?? 'unknown'}`, max, windowMs)
			? Effect.void
			: Effect.fail(new TooManyRequests({ message: 'Too many tries; wait a few minutes' }))

	const routes: ReadonlyArray<Route> = [
		{
			method: 'GET',
			pattern: /^\/api\/info$/,
			open: true,
			handler: ({ info }) =>
				Effect.succeed({ service: 'papaya-sync', version: info.version }),
		},
		{
			method: 'POST',
			pattern: /^\/api\/auth\/code$/,
			open: true,
			handler: (context) =>
				Effect.gen(function* () {
					yield* throttle(context, 'code', 10, 3 * MINUTE)
					const input = yield* Effect.flatMap(body(context.request), decode(CodeRequest))
					const accounts = yield* Accounts.Service
					const sent = yield* accounts.requestCode(input.email, input.browser?.name)
					return { pending: sent.pending, expires: new Date(sent.expires).toISOString() }
				}),
		},
		{
			method: 'POST',
			pattern: /^\/api\/auth\/verify$/,
			open: true,
			handler: (context) =>
				Effect.gen(function* () {
					yield* throttle(context, 'verify', 10, 15 * MINUTE)
					const input = yield* Effect.flatMap(
						body(context.request),
						decode(VerifyRequest),
					)
					const accounts = yield* Accounts.Service
					const { token, caller } = yield* accounts.verifyCode({
						pending: input.pending,
						code: input.code,
						browserId: input.browser.id,
						browserName: input.browser.name,
					})
					return {
						token,
						user: { email: caller.email },
						browser: { id: caller.browserId, name: caller.browserName },
					}
				}),
		},
		{
			method: 'GET',
			pattern: /^\/api\/auth$/,
			web: true,
			handler: (context) =>
				Effect.map(callerOf(context), (caller) => ({
					user: { email: caller.email },
					// The dashboard is no browser
					browser: caller.browserId
						? { id: caller.browserId, name: caller.browserName }
						: null,
				})),
		},
		{
			// Sign this browser out: its token stops working; its pushes stay
			method: 'DELETE',
			pattern: /^\/api\/auth$/,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const accounts = yield* Accounts.Service
					yield* accounts.revokeBrowser(caller.userId, caller.browserId)
					return { signedOut: true }
				}),
		},
		{
			method: 'GET',
			pattern: /^\/api\/browsers$/,
			web: true,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const pushes = yield* Pushes.Service
					return yield* pushes.browsers(caller.userId, caller.browserId)
				}),
		},
		{
			// Sign another of your browsers out, at once
			method: 'DELETE',
			pattern: /^\/api\/browsers\/([^/]+)$/,
			web: true,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const accounts = yield* Accounts.Service
					const revoked = yield* accounts.revokeBrowser(caller.userId, context.params[0]!)
					return { revoked }
				}),
		},
		{
			method: 'GET',
			pattern: /^\/api\/browsers\/([^/]+)\/pushes$/,
			web: true,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const pushes = yield* Pushes.Service
					const before = context.url.searchParams.get('before')
					const limit = context.url.searchParams.get('limit')
					return yield* pushes.history(caller.userId, context.params[0]!, {
						...(before ? { before: Number(before) || undefined } : {}),
						...(limit ? { limit: Number(limit) || undefined } : {}),
					})
				}),
		},
		{
			method: 'GET',
			pattern: /^\/api\/pushes\/([^/]+)$/,
			web: true,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const pushes = yield* Pushes.Service
					return yield* pushes.read(caller.userId, context.params[0]!)
				}),
		},
		{
			method: 'POST',
			pattern: /^\/api\/pushes$/,
			created: true,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const input = yield* Effect.flatMap(body(context.request), decode(PushRequest))
					const pushes = yield* Pushes.Service
					return yield* pushes.commit(caller, input)
				}),
		},
		{
			// Which of these saved tabs the server hasn't got
			method: 'POST',
			pattern: /^\/api\/entries\/missing$/,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const { ids } = yield* Effect.flatMap(body(context.request), decode(IdsRequest))
					const pushes = yield* Pushes.Service
					return { missing: yield* pushes.missing(caller.userId, ids) }
				}),
		},
		{
			method: 'POST',
			pattern: /^\/api\/entries$/,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const { entries } = yield* Effect.flatMap(
						body(context.request),
						decode(EntriesUpload),
					)
					const pushes = yield* Pushes.Service
					return yield* pushes.storeEntries(caller.userId, entries)
				}),
		},
		{
			// Saved tabs by id, many at once (POST, since a list of ids is long)
			method: 'POST',
			pattern: /^\/api\/entries\/read$/,
			web: true,
			handler: (context) =>
				Effect.gen(function* () {
					const caller = yield* callerOf(context)
					const { ids } = yield* Effect.flatMap(body(context.request), decode(IdsRequest))
					const pushes = yield* Pushes.Service
					return yield* pushes.readEntries(caller.userId, ids)
				}),
		},
	]

	const web = makeWeb({ assets: options.assets })

	/** Answer one request; never fails, every error becomes its response */
	return (request: Request, info: RequestInfo): Effect.Effect<Response, never, Services> =>
		Effect.gen(function* () {
			const url = new URL(request.url)
			// Everything outside /api is the dashboard, for people rather than Papaya
			if (!url.pathname.startsWith('/api/') && url.pathname !== '/api')
				return yield* web(request, info)
			if (request.method === 'OPTIONS')
				return new Response(null, { status: 204, headers: CORS })
			const method = request.method === 'HEAD' ? 'GET' : request.method
			let found: { route: Route; params: string[] } | undefined
			let pathMatched = false
			for (const route of routes) {
				const match = route.pattern.exec(url.pathname)
				if (!match) continue
				pathMatched = true
				if (route.method === method) {
					found = { route, params: match.slice(1).map(decodeURIComponent) }
					break
				}
			}
			if (!found) {
				return pathMatched
					? json(
							{
								error: 'MethodNotAllowed',
								message: `${request.method} isn't allowed here`,
							},
							405,
						)
					: errorResponse(new NotFound({ message: `Nothing at ${url.pathname}` }))
			}

			let caller: Accounts.Caller | undefined
			if (!found.route.open) {
				const token = /^Bearer\s+(\S+)$/i.exec(
					request.headers.get('authorization') ?? '',
				)?.[1]
				const accounts = yield* Accounts.Service
				caller = token ? yield* accounts.authenticate(token) : undefined
				// The dashboard: its cookie, for what it may call, and only from its own pages
				const session =
					!token && found.route.web ? readCookie(request, 'session') : undefined
				if (session) {
					if (crossSite(request, originOf(request, info.secure)))
						return json(
							{
								error: 'Forbidden',
								message: "Requests from another site can't change anything here",
							},
							403,
						)
					const user = yield* accounts.authenticateWeb(session)
					if (user)
						caller = {
							userId: user.id,
							email: user.email,
							browserId: '',
							browserName: '',
						}
				}
				if (!caller)
					return errorResponse(
						new Unauthorized({
							message: token
								? 'This browser is signed out; sign in again'
								: 'Sign in first',
						}),
					)
			}

			const { route, params } = found
			return yield* route.handler({ request, url, params, info, caller }).pipe(
				Effect.map((result) => json(result, route.created ? 201 : 200)),
				Effect.catch((error) => Effect.succeed(errorResponse(error))),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					Log.error('request failed', {
						path: new URL(request.url).pathname,
						cause: String(cause),
					})
					return json(
						{ error: 'Internal', message: 'Something went wrong on the server' },
						500,
					)
				}),
			),
		)
}
