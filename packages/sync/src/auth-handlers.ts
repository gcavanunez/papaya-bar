import { Api } from '@papaya/protocol/api'
import { CodeRejected, TooManyRequests } from '@papaya/protocol/errors'
import { Effect } from 'effect'
import { HttpApiBuilder } from 'effect/http-api'
import { requestContext, type RequestContext } from './access'
import * as Accounts from './accounts'
import { rateLimiter } from './limits'

const MINUTE = 60_000

const iso = (at: number) => new Date(at).toISOString()

/** One limiter for both groups, so a browser and the dashboard share each address's tries */
const limiter = () => {
	const limit = rateLimiter()
	return (context: RequestContext, kind: string, max: number, windowMs: number) =>
		limit(`${kind}:${context.client ?? 'unknown'}`, max, windowMs)
			? Effect.void
			: Effect.fail(new TooManyRequests({ message: 'Too many tries; wait a few minutes' }))
}

/** A browser signing in, for a token of its own, and signing itself out */
export const authHandlers = HttpApiBuilder.group(Api, 'auth', (handlers) =>
	Effect.gen(function* () {
		const accounts = yield* Accounts.Service
		const throttle = limiter()
		return handlers
			.handle('auth.code', ({ payload }) =>
				Effect.gen(function* () {
					yield* throttle(yield* requestContext, 'code', 10, 3 * MINUTE)
					const sent = yield* accounts.requestCode(payload.email, payload.browser?.name)
					return { pending: sent.pending, expires: iso(sent.expires) }
				}),
			)
			.handle('auth.verify', ({ payload }) =>
				Effect.gen(function* () {
					yield* throttle(yield* requestContext, 'verify', 10, 15 * MINUTE)
					const { token, caller } = yield* accounts.verifyCode({
						pending: payload.pending,
						code: payload.code,
						browserId: payload.browser.id,
						browserName: payload.browser.name,
					})
					return {
						token,
						user: { email: caller.email },
						browser: { id: caller.browserId, name: caller.browserName },
					}
				}),
			)
			.handle('auth.status', () =>
				Effect.gen(function* () {
					const { actor } = yield* requestContext
					if (actor?.kind === 'browser')
						return {
							user: { email: actor.caller.email },
							browser: { id: actor.caller.browserId, name: actor.caller.browserName },
						}
					return { user: { email: actor?.user.email ?? '' }, browser: null }
				}),
			)
			.handle('auth.signOut', () =>
				Effect.gen(function* () {
					const { actor } = yield* requestContext
					if (actor?.kind === 'browser')
						yield* accounts.revokeBrowser(actor.caller.userId, actor.caller.browserId)
					return { signedOut: true }
				}),
			)
	}),
)

/** The dashboard signing in with the same emailed code, for a cookie */
export const webHandlers = HttpApiBuilder.group(Api, 'web', (handlers) =>
	Effect.gen(function* () {
		const accounts = yield* Accounts.Service
		const throttle = limiter()
		return handlers
			.handle('web.code', ({ payload }) =>
				Effect.gen(function* () {
					const context = yield* requestContext
					yield* throttle(context, 'web-code', 10, 3 * MINUTE)
					const sent = yield* accounts.requestCode(payload.email, undefined, context.host)
					context.cookies.push({
						kind: 'pending',
						value: sent.pending,
						maxAgeMs: Accounts.CODE_TTL,
					})
					return { expires: iso(sent.expires) }
				}),
			)
			.handle('web.verify', ({ payload }) =>
				Effect.gen(function* () {
					const context = yield* requestContext
					yield* throttle(context, 'web-verify', 10, 15 * MINUTE)
					const forget = () =>
						context.cookies.push({ kind: 'pending', value: '', maxAgeMs: 0 })
					if (!context.pending)
						return yield* new CodeRejected({
							message: 'That code has expired; ask for a new one',
							final: true,
						})
					const { session, user } = yield* accounts
						.startWebSession({
							pending: context.pending,
							code: payload.code,
							userAgent: context.userAgent,
						})
						.pipe(
							Effect.tapError((error) => Effect.sync(() => error.final && forget())),
						)
					forget()
					context.cookies.push({
						kind: 'session',
						value: session,
						maxAgeMs: Accounts.WEB_SESSION_TTL,
					})
					return { user: { email: user.email } }
				}),
			)
			.handle('web.signOut', () =>
				Effect.gen(function* () {
					const context = yield* requestContext
					if (context.session) yield* accounts.endWebSession(context.session)
					context.cookies.push({ kind: 'session', value: '', maxAgeMs: 0 })
					return {}
				}),
			)
	}),
)
