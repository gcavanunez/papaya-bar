/**
 * The dashboard, at the service's own address: sign in with an emailed code, then look at
 * what each of your browsers pushed. It only reads pushes; the one thing it changes is who
 * is signed in (you here, or one of your browsers).
 *
 * Signing in here keeps a session in a cookie (HttpOnly, SameSite=Lax, and __Host- with
 * Secure behind HTTPS). Since a cookie goes along with requests other sites make, every
 * form post is refused unless the browser says it comes from this site.
 */
import { Effect } from 'effect'
import * as Accounts from '../accounts'
import { CODE_TTL, WEB_SESSION_TTL } from '../accounts'
import type { Index } from '../delta'
import { rateLimiter } from '../limits'
import * as Pushes from '../pushes'
import type { BrowserInfo, PushInfo } from '../pushes'
import type { WebAssets } from './assets'
import { cookieName, crossSite, originOf, readCookies, type CookieKind as Kind } from './cookies'
import { SCRIPT_HASH, layout, type Html } from './html'
import {
	browserPage,
	browsersPage,
	checkpointsOf,
	codePage,
	notFoundPage,
	openSessionOf,
	pushesPage,
	sessionPage,
	sessionsOf,
	signInPage,
	type SessionContent,
} from './pages'

export interface WebInfo {
	readonly client: string | undefined
	/** Reached over HTTPS, as said by a trusted proxy: cookies are Secure and __Host- */
	readonly secure: boolean
	readonly version: string
}

type Services = Accounts.Service | Pushes.Service

const MINUTE = 60_000

/** The app (the extension's Sessions pages): its own scripts and styles, and the API */
const APP_HEADERS = {
	'content-type': 'text/html; charset=utf-8',
	'cache-control': 'no-store',
	'content-security-policy':
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; font-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
	'referrer-policy': 'no-referrer',
	'x-content-type-options': 'nosniff',
}

const HTML_HEADERS = {
	'content-type': 'text/html; charset=utf-8',
	'cache-control': 'no-store',
	'content-security-policy': `default-src 'none'; script-src ${SCRIPT_HASH}; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
	'referrer-policy': 'no-referrer',
	'x-content-type-options': 'nosniff',
}

/**
 * `assets`: the dashboard app's build. With it, signed in, the dashboard is the extension's
 * own Sessions pages; without it, the pages below, written here.
 */
export function makeWeb(options: { assets?: WebAssets | undefined } = {}) {
	const limit = rateLimiter()
	const assets = options.assets

	return (request: Request, info: WebInfo): Effect.Effect<Response, never, Services> =>
		Effect.gen(function* () {
			const url = new URL(request.url)
			const host = request.headers.get('host') ?? url.host
			const origin = originOf(request, info.secure)
			const cookies = readCookies(request.headers.get('cookie'))
			const cookie = (kind: Kind) =>
				cookies[cookieName(kind, true)] ?? cookies[cookieName(kind, false)]
			const setCookies: string[] = []
			const setCookie = (kind: Kind, value: string, maxAgeMs: number) =>
				setCookies.push(
					`${cookieName(kind, info.secure)}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${info.secure ? '; Secure' : ''}`,
				)
			const clearCookie = (kind: Kind) => setCookie(kind, '', 0)

			const accounts = yield* Accounts.Service
			const pushes = yield* Pushes.Service
			const signedIn = cookie('session')
			const user = signedIn ? yield* accounts.authenticateWeb(signedIn) : undefined

			const respond = (
				body: string | null,
				status: number,
				headers: Record<string, string> = {},
			) => {
				const all = new Headers({ ...HTML_HEADERS, ...headers })
				for (const value of setCookies) all.append('set-cookie', value)
				return new Response(body, { status, headers: all })
			}
			const page = (title: string, body: Html, status = 200) =>
				respond(layout({ title, body, email: user?.email, version: info.version }), status)
			const redirect = (to: string) => respond(null, 303, { location: to })
			const notFound = (what?: string) => page('Not found', notFoundPage(what), 404)
			const throttled = (kind: string, max: number, windowMs: number) =>
				!limit(`web-${kind}:${info.client ?? 'unknown'}`, max, windowMs)
			const form = () =>
				Effect.promise(
					async () => new URLSearchParams(await request.text().catch(() => '')),
				)

			if (crossSite(request, origin))
				return respond('Requests from another site can’t change anything here', 403, {
					'content-type': 'text/plain; charset=utf-8',
				})

			const path = url.pathname.replace(/\/+$/, '') || '/'
			const method = request.method === 'HEAD' ? 'GET' : request.method

			// ---------- The app, when there's a build of it ----------

			if (assets && method === 'GET') {
				if (path.startsWith('/assets/') || /^\/[^/]+\.[a-z0-9]+$/i.test(path)) {
					const file = yield* Effect.promise(() => assets.file(path))
					if (file)
						return new Response(file.body, {
							headers: {
								'content-type': file.type,
								'x-content-type-options': 'nosniff',
								// Built files are named by their content, so they never change
								'cache-control': path.startsWith('/assets/')
									? 'public, max-age=31536000, immutable'
									: 'public, max-age=3600',
							},
						})
					if (path.startsWith('/assets/'))
						return respond('Not found', 404, { 'content-type': 'text/plain' })
				}
				if (user && (path === '/' || path.startsWith('/browsers'))) {
					const app = yield* Effect.promise(() => assets.page())
					if (app) return new Response(app, { headers: APP_HEADERS })
				}
			}

			// ---------- Signing in and out ----------

			if (path === '/' && method === 'GET') {
				if (!user) {
					if (cookie('pending') && !url.searchParams.has('again'))
						return page('Sign in', codePage({}))
					return page('Sign in', signInPage({ host }))
				}
				const list = yield* pushes.browsers(user.id)
				const withOpen = yield* Effect.forEach(list, (browser) =>
					Effect.gen(function* () {
						if (!browser.head) return browser
						const { index, push } = yield* Effect.orDie(
							pushes.read(user.id, browser.head.id),
						)
						const open = sessionsOf(index).find((s) => s.id === openSessionOf(push))
						return { ...browser, openName: open?.name }
					}),
				)
				return page('Your browsers', browsersPage(withOpen, host))
			}

			if (path === '/sign-in' && method === 'POST') {
				const email = (yield* form()).get('email') ?? ''
				if (throttled('code', 10, 3 * MINUTE))
					return page(
						'Sign in',
						signInPage({ host, error: 'Too many tries; wait a few minutes' }),
						429,
					)
				return yield* accounts.requestCode(email, undefined, host).pipe(
					Effect.map(({ pending }) => {
						setCookie('pending', pending, CODE_TTL)
						return page('Check your email', codePage({ email: email.trim() }))
					}),
					Effect.catch((error) =>
						Effect.succeed(
							page(
								'Sign in',
								signInPage({ host, error: error.message }),
								error._tag === 'TooManyRequests'
									? 429
									: error._tag === 'EmailError'
										? 502
										: 400,
							),
						),
					),
				)
			}

			if (path === '/verify' && method === 'POST') {
				const code = (yield* form()).get('code') ?? ''
				const pending = cookie('pending')
				if (!pending)
					return page(
						'Sign in',
						signInPage({ host, error: 'That code has expired; ask for a new one' }),
						400,
					)
				if (throttled('verify', 10, 15 * MINUTE))
					return page(
						'Check your email',
						codePage({ error: 'Too many tries; wait a few minutes' }),
						429,
					)
				return yield* accounts
					.startWebSession({
						pending,
						code,
						userAgent: request.headers.get('user-agent') ?? undefined,
					})
					.pipe(
						Effect.map(({ session }) => {
							clearCookie('pending')
							setCookie('session', session, WEB_SESSION_TTL)
							return redirect('/')
						}),
						Effect.catch((error) => {
							if (error.final) {
								clearCookie('pending')
								return Effect.succeed(
									page(
										'Sign in',
										signInPage({ host, error: error.message }),
										400,
									),
								)
							}
							return Effect.succeed(
								page('Check your email', codePage({ error: error.message }), 400),
							)
						}),
					)
			}

			if (path === '/sign-out' && method === 'POST') {
				if (signedIn) yield* accounts.endWebSession(signedIn)
				clearCookie('session')
				return redirect('/')
			}

			// ---------- What your browsers pushed ----------

			const match =
				/^\/browsers\/([^/]+)(?:\/(sessions)\/([^/]+)|\/(pushes|sign-out))?$/.exec(path)
			if (!match) return method === 'GET' ? notFound() : respond('Not allowed', 405)
			if (!user) return method === 'GET' ? redirect('/') : respond('Sign in first', 401)
			const browserId = decodeURIComponent(match[1]!)
			const browser = (yield* pushes.browsers(user.id)).find((b) => b.id === browserId)
			if (!browser) return notFound('No browser of yours has that id')
			const id = encodeURIComponent(browser.id)

			if (match[4] === 'sign-out') {
				if (method !== 'POST') return respond('Not allowed', 405)
				yield* accounts.revokeBrowser(user.id, browser.id)
				return redirect(`/browsers/${id}`)
			}
			if (method !== 'GET') return respond('Not allowed', 405)

			if (match[4] === 'pushes') {
				const before = Number(url.searchParams.get('before')) || undefined
				const list = yield* Effect.orDie(
					pushes.history(
						user.id,
						browser.id,
						before ? { before, limit: 50 } : { limit: 50 },
					),
				)
				return page(`${browser.name}: pushes`, pushesPage({ browser, pushes: list }))
			}

			if (!browser.head)
				return page(browser.name, notFoundPage(`${browser.name} hasn't pushed yet`))
			// The latest push, or an earlier one of this browser's
			const asked = url.searchParams.get('push')
			const found = yield* pushes.read(user.id, asked || browser.head.id).pipe(
				Effect.map((read) => (read.push.browserId === browser.id ? read : undefined)),
				Effect.catch(() => Effect.succeed(undefined)),
			)
			if (!found) return notFound('That push isn’t one of this browser’s')
			const view: { push: PushInfo; index: Index; latest: boolean; browser: BrowserInfo } = {
				...found,
				browser,
				latest: found.push.id === browser.head.id,
			}

			if (!match[2]) return page(browser.name, browserPage(view))

			const sessionId = decodeURIComponent(match[3]!)
			const session = sessionsOf(view.index).find((s) => s.id === sessionId)
			if (!session) return notFound(`${browser.name} had no such session then`)
			const checkpoints = checkpointsOf(view.index, session.id)
			const checkpoint = checkpoints.find((c) => c.id === url.searchParams.get('checkpoint'))
			const entryId = checkpoint?.id ?? session.contentId
			const content = entryId
				? (yield* Effect.orDie(pushes.readEntries(user.id, [entryId]))).entries[entryId]
				: { tabs: [], groups: [], windows: [] }
			return page(
				`${session.name} · ${browser.name}`,
				sessionPage({
					...view,
					session,
					checkpoints,
					checkpoint,
					content: content as SessionContent | undefined,
				}),
			)
		})
}
