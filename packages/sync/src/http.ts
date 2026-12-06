import { Api, endpointOf } from '@papaya/protocol/api'
import { Authorization } from '@papaya/protocol/authorization'
import { Context, Effect, Layer } from 'effect'
import { HttpRouter, HttpServer } from 'effect/http'
import { HttpApiBuilder, HttpApiScalar, OpenApi } from 'effect/http-api'
import {
	attach,
	crossSite,
	denied,
	isPublic,
	originOf,
	readCookie,
	setCookieHeader,
	usesCookies,
	type Actor,
} from './access'
import * as Accounts from './accounts'
import { authHandlers, webHandlers } from './auth-handlers'
import {
	browsersHandlers,
	entriesHandlers,
	liveHandlers,
	pushesHandlers,
	serverHandlers,
} from './handlers'
import type { Live } from './live'
import * as Log from './log'
import type * as Pushes from './pushes'
import { schemaErrorLayer } from './schema-error'
import type { WebAssets } from './web/assets'
import { makeWeb } from './web/web'

/**
 * The service as a plain `Request → Response` function: Bun.serve runs it at home, and a
 * Cloudflare Worker could run it as it is.
 *
 * Everything under /api is the API (`@papaya/protocol/api`), and everything else is the
 * dashboard app. Before a request reaches the API it's checked here, once: its size, who's
 * calling (a browser's `Authorization: Bearer pb_…`, or the dashboard's cookie), whether
 * they may call that endpoint, and, when it rides on the cookie, that it came from the
 * dashboard's own pages. Papaya calls the API from chrome-extension:// pages, with no
 * cookies, so any origin may call it (CORS `*`).
 */

/** A request's body, at most: the extension uploads saved tabs in batches below this */
export const BODY_LIMIT = 8 * 1024 * 1024

export const DOCS_PATH = '/api/docs'
export const OPENAPI_PATH = '/api/openapi.json'

export interface RequestInfo {
	/** The address the request came from, as the network rule saw it */
	readonly client: string | undefined
	/** Reached over HTTPS, as said by a trusted proxy */
	readonly secure: boolean
}

type Services = Accounts.Service | Pushes.Service

/**
 * The reference page is one inline script. It may talk to this service and nothing else, so
 * neither it nor its request tester can reach another host with a token typed into it.
 */
const DOCS_HEADERS = {
	'content-security-policy':
		"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; worker-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
	'referrer-policy': 'no-referrer',
	'x-content-type-options': 'nosniff',
}

/**
 * Scalar options Effect's config type doesn't list; the config reaches Scalar as JSON. The
 * developer toolbar (shown on localhost) offers Share, which uploads the spec to scalar.com.
 */
const SCALAR_EXTRAS = { showDeveloperTools: 'never', telemetry: false }

const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
	'access-control-allow-headers': 'authorization, content-type',
	'access-control-max-age': '600',
}

/** An error as the API answers one: `{ _tag, message, …its fields }` */
const refuse = (status: number, _tag: string, message: string) =>
	new Response(JSON.stringify({ _tag, message }), {
		status,
		headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS },
	})

/** The API, as Effect's router serves it from the contract */
const apiLayer = (services: Context.Context<Services>, version: string, live: Live) => {
	const versioned = Api.annotateMerge(OpenApi.annotations({ version }))
	return Layer.merge(
		HttpApiBuilder.layer(versioned, { openapiPath: OPENAPI_PATH }).pipe(
			Layer.provide([
				serverHandlers(version),
				liveHandlers(live),
				authHandlers,
				webHandlers,
				browsersHandlers,
				pushesHandlers,
				entriesHandlers,
			]),
			// Every request is checked in the dispatcher below before it reaches the API
			Layer.provide(
				Layer.succeed(
					Authorization,
					Authorization.of((effect) => effect),
				),
			),
			Layer.provide(schemaErrorLayer),
			Layer.provide(Layer.succeedContext(services)),
			Layer.provide(HttpServer.layerServices),
		),
		HttpApiScalar.layer(versioned, {
			path: DOCS_PATH,
			scalar: { layout: 'modern', darkMode: true, withDefaultFonts: false, ...SCALAR_EXTRAS },
		}),
	)
}

export function makeHandler(options: {
	readonly services: Context.Context<Services>
	readonly version: string
	readonly assets?: WebAssets | undefined
	readonly live: Live
}) {
	const api = HttpRouter.toWebHandler(apiLayer(options.services, options.version, options.live), {
		disableLogger: true,
	})
	const web = makeWeb({ assets: options.assets })
	const accounts = Context.get(options.services, Accounts.Service)

	const dispatch = (request: Request, info: RequestInfo): Effect.Effect<Response> =>
		Effect.gen(function* () {
			const url = new URL(request.url)
			if (!url.pathname.startsWith('/api/')) return yield* Effect.promise(() => web(request))
			if (request.method === 'OPTIONS')
				return new Response(null, { status: 204, headers: CORS })
			if (Number(request.headers.get('content-length')) > BODY_LIMIT)
				return refuse(
					413,
					'TooLarge',
					'The request is over 8 MB; send it in smaller batches',
				)

			const docs = url.pathname === DOCS_PATH || url.pathname === OPENAPI_PATH
			const route = docs
				? undefined
				: endpointOf(request.method === 'HEAD' ? 'GET' : request.method, url.pathname)
			if (route && 'missing' in route)
				return route.missing === 'path'
					? refuse(404, 'NotFound', `Nothing at ${url.pathname}`)
					: refuse(405, 'MethodNotAllowed', `${request.method} isn't allowed here`)
			const endpoint = route?.name

			// Who's calling: a browser by its token, or else the dashboard by its cookie
			const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
			const session = readCookie(request, 'session')
			let actor: Actor | undefined
			if (token) {
				const caller = yield* accounts.authenticate(token)
				if (caller) actor = { kind: 'browser', caller }
			} else if (session) {
				const user = yield* accounts.authenticateWeb(session)
				if (user) actor = { kind: 'dashboard', user, session }
			}

			if (endpoint && !isPublic(endpoint)) {
				if (!actor)
					return refuse(
						401,
						'Unauthorized',
						token ? 'This browser is signed out; sign in again' : 'Sign in first',
					)
				const reason = denied(actor, endpoint)
				if (reason) return refuse(403, 'Forbidden', reason)
			}
			if (
				endpoint &&
				usesCookies(actor, endpoint) &&
				crossSite(request, originOf(request, info.secure))
			)
				return refuse(
					403,
					'Forbidden',
					"Requests from another site can't change anything here",
				)

			const cookies: Parameters<typeof setCookieHeader>[0][] = []
			attach(request, {
				actor,
				client: info.client,
				userAgent: request.headers.get('user-agent') ?? undefined,
				secure: info.secure,
				host: request.headers.get('host') ?? url.host,
				pending: readCookie(request, 'pending'),
				session,
				cookies,
			})
			const answer = yield* Effect.promise(() => api.handler(request))

			const headers = new Headers(answer.headers)
			for (const [name, value] of Object.entries(CORS)) headers.set(name, value)
			if (url.pathname === DOCS_PATH)
				for (const [name, value] of Object.entries(DOCS_HEADERS)) headers.set(name, value)
			else if (!docs) headers.set('cache-control', 'no-store')
			for (const change of cookies)
				headers.append('set-cookie', setCookieHeader(change, info.secure))
			return new Response(answer.body, { status: answer.status, headers })
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(() => {
					Log.error('request failed', {
						path: new URL(request.url).pathname,
						cause: String(cause),
					})
					return refuse(500, 'Internal', 'Something went wrong on the server')
				}),
			),
		)

	return {
		handle: (request: Request, info: RequestInfo) => Effect.runPromise(dispatch(request, info)),
		dispose: () => api.dispose(),
	}
}
