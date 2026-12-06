import type { EndpointName } from '@papaya/protocol/api'
import { Effect } from 'effect'
import { HttpServerRequest } from 'effect/http'
import type { Caller, User } from './accounts'

/** Who a request acts as */
export type Actor =
	/** A browser, by its token: Papaya's extension pages and worker */
	| { readonly kind: 'browser'; readonly caller: Caller }
	/** The dashboard at the service's own address, by its cookie */
	| { readonly kind: 'dashboard'; readonly user: User; readonly session: string }

export interface CookieChange {
	readonly kind: CookieKind
	readonly value: string
	readonly maxAgeMs: number
}

/** What the dispatcher learned about a request, for the handlers */
export interface RequestContext {
	readonly actor: Actor | undefined
	/** The address the request came from, as the network rule saw it; rate limits key on it */
	readonly client: string | undefined
	readonly userAgent: string | undefined
	/** Reached over HTTPS, as said by a trusted proxy */
	readonly secure: boolean
	/** The host the browser used, for the sign-in email ("type it on sync.example.com") */
	readonly host: string
	/** The dashboard's pending sign-in, from asking for a code */
	readonly pending: string | undefined
	/** The dashboard's session cookie, as sent */
	readonly session: string | undefined
	/** Cookies the handlers set; the dispatcher writes them on the response */
	readonly cookies: CookieChange[]
}

const contexts = new WeakMap<object, RequestContext>()

/** Keyed by the request itself, which the API sees as its `source` */
export const attach = (request: Request, context: RequestContext) => contexts.set(request, context)

export const requestContext = Effect.gen(function* () {
	const request = yield* HttpServerRequest.HttpServerRequest
	const context = contexts.get(request.source)
	if (!context)
		return yield* Effect.die(new Error('A request reached a handler without the dispatcher'))
	return context
})

/** The account a request acts for, and its browser (none, for the dashboard) */
export const currentCaller: Effect.Effect<Caller, never, HttpServerRequest.HttpServerRequest> =
	Effect.flatMap(requestContext, ({ actor }) => {
		if (actor?.kind === 'browser') return Effect.succeed(actor.caller)
		if (actor?.kind === 'dashboard')
			return Effect.succeed({
				userId: actor.user.id,
				email: actor.user.email,
				browserId: '',
				browserName: '',
			})
		return Effect.die(new Error('A signed-in endpoint ran signed out'))
	})

// ---------- Who may call what ----------

/** Anyone may: what this is, and signing in or out */
const PUBLIC: ReadonlySet<EndpointName> = new Set<EndpointName>([
	'server.info',
	'auth.code',
	'auth.verify',
	'web.code',
	'web.verify',
	'web.signOut',
])

/** Only a browser, by its token: pushing, and signing itself out. The dashboard only looks. */
const BROWSER_ONLY: ReadonlySet<EndpointName> = new Set<EndpointName>([
	'auth.signOut',
	'pushes.commit',
	'entries.missing',
	'entries.upload',
])

export const isPublic = (endpoint: EndpointName) => PUBLIC.has(endpoint)

/** Why this actor may not call this endpoint, or undefined when it may */
export function denied(actor: Actor, endpoint: EndpointName): string | undefined {
	if (actor.kind === 'dashboard' && BROWSER_ONLY.has(endpoint))
		return 'Only a browser signed in to Papaya can do that; the dashboard only looks'
	return undefined
}

/** Whether a request is signed in by the dashboard's cookies, so must come from its own pages */
export const usesCookies = (actor: Actor | undefined, endpoint: EndpointName) =>
	actor?.kind === 'dashboard' || endpoint.startsWith('web.')

// ---------- The dashboard's cookies ----------

export type CookieKind = 'session' | 'pending'

/** `__Host-` and Secure behind HTTPS (said by a trusted proxy); plain over the tailnet address */
export const cookieName = (kind: CookieKind, secure: boolean) =>
	secure ? `__Host-papaya_${kind}` : `papaya_${kind}`

export function readCookies(header: string | null): Record<string, string> {
	const cookies: Record<string, string> = {}
	for (const part of (header ?? '').split(';')) {
		const at = part.indexOf('=')
		if (at > 0)
			cookies[part.slice(0, at).trim()] = decodeURIComponent(part.slice(at + 1).trim())
	}
	return cookies
}

/** A cookie of either name, as a browser sends it */
export const readCookie = (request: Request, kind: CookieKind) => {
	const cookies = readCookies(request.headers.get('cookie'))
	return cookies[cookieName(kind, true)] ?? cookies[cookieName(kind, false)]
}

export const setCookieHeader = (change: CookieChange, secure: boolean) =>
	`${cookieName(change.kind, secure)}=${encodeURIComponent(change.value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(change.maxAgeMs / 1000)}${secure ? '; Secure' : ''}`

/** The origin a browser used, as far as this service can tell */
export const originOf = (request: Request, secure: boolean) =>
	`${secure ? 'https' : 'http'}://${request.headers.get('host') ?? new URL(request.url).host}`

/**
 * Anything but a read that the browser says came from another site (or, without that,
 * another origin): a browser sends a site's cookies along with requests other sites make.
 * `same-site` is refused too, so other services on the same domain can't write here.
 */
export function crossSite(request: Request, origin: string) {
	if (request.method === 'GET' || request.method === 'HEAD') return false
	const site = request.headers.get('sec-fetch-site')
	if (site) return site !== 'same-origin' && site !== 'none'
	const from = request.headers.get('origin')
	return from !== null && from !== origin
}
