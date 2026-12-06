import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Context, Effect, Layer } from 'effect'
import * as Email from './email'
import { CodeRejected, EmailError, InvalidInput, TooManyRequests } from './errors'
import * as Log from './log'
import { Db } from './sql'

/**
 * Who may sign in, and the browsers they signed in: people on an allowlist ask for a code,
 * emailed to them, and type it in Papaya. A browser extension has no use for a session
 * cookie, so a sign-in gives that browser a token of its own (pb_…), which every push and
 * read then carries.
 * Every secret (pending id, code, token) is random and stored only as its SHA-256.
 */

const MINUTE = 60_000
export const CODE_LENGTH = 6
export const CODE_TTL = 15 * MINUTE
const MAX_ATTEMPTS = 5
const CODES_PER_ADDRESS = 5
/** How often a browser's last-seen time is written, at most */
const SEEN_EVERY = MINUTE
/** A dashboard session lasts this long from when it was last used */
export const WEB_SESSION_TTL = 30 * 24 * 60 * MINUTE
export const TOKEN_PREFIX = 'pb_'

// Crockford's base32: no I, L, O or U, so a code survives being read aloud or retyped
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export const generateCode = () =>
	Array.from(randomBytes(CODE_LENGTH), (byte) => ALPHABET[byte & 31]).join('')

/** Forgive the usual misreadings: O is 0, I and L are 1; spaces and dashes are dropped */
export const sanitizeCode = (code: string) =>
	code
		.toUpperCase()
		.replaceAll('O', '0')
		.replaceAll(/[IL]/g, '1')
		.replaceAll(/[^0-9A-HJKMNP-TV-Z]/g, '')

export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const secret = (bytes = 32) => randomBytes(bytes).toString('base64url')
const same = (left: string, right: string) =>
	left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right))

export const normalizeEmail = (raw: string) => raw.trim().toLowerCase()
const validEmail = (address: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)

/** A browser's id is the one Papaya made for it: a UUID, or anything as plain */
export const validBrowserId = (id: string) => /^[A-Za-z0-9_-]{1,100}$/.test(id)
/** A browser's name as shown to its other browsers: one line, 60 characters at most */
export const cleanName = (name: string | undefined) =>
	(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'A browser'

const iso = (at: number) => new Date(at).toISOString()

export interface User {
	readonly id: string
	readonly email: string
}

/** The browser a request comes from, by its token */
export interface Caller {
	readonly userId: string
	readonly email: string
	readonly browserId: string
	readonly browserName: string
}

export interface UserInfo {
	readonly email: string
	readonly created: string
	/** Set when removed from the list; their pushes are kept */
	readonly removed?: string
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** Where a code was asked for, for its email: in Papaya on a browser, or on the dashboard */
function whereOf(browserName: string | undefined, webHost: string | undefined) {
	if (webHost) return `on ${webHost}`
	return browserName ? `in Papaya on ${cleanName(browserName)}` : 'in Papaya'
}

function codeMessage(to: string, code: string, where: string): Email.Message {
	const minutes = CODE_TTL / MINUTE
	const text = [
		'Your Papaya sign-in code:',
		'',
		code,
		'',
		`Type it ${where} within ${minutes} minutes.`,
		'',
		"If you didn't ask to sign in, ignore this email; nothing happens without the code.",
	].join('\n')
	const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#17191c;max-width:480px">
<p>Your Papaya sign-in code:</p>
<p style="font:600 28px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:4px;margin:18px 0">${code}</p>
<p>Type it ${escapeHtml(where)} within ${minutes} minutes.</p>
<p style="color:#6b7078">If you didn't ask to sign in, ignore this email; nothing happens without the code.</p>
</div>`
	return { to, subject: `${code} is your Papaya sign-in code`, text, html }
}

export interface Interface {
	readonly users: Effect.Effect<ReadonlyArray<UserInfo>>
	/** Let someone sign in; adding someone removed before brings their pushes back */
	readonly addUser: (email: string) => Effect.Effect<UserInfo, InvalidInput>
	/** Stop someone signing in, and sign out every browser and dashboard session of theirs; their pushes are kept */
	readonly removeUser: (email: string) => Effect.Effect<{ removed: boolean; signedOut: number }>
	readonly findUser: (email: string) => Effect.Effect<User | undefined>
	/**
	 * Email a sign-in code. An address off the list gets the same answer and no email (and
	 * mail goes out in the background), so neither the answer nor its timing tells who has an
	 * account. Returns the pending id the browser sends back with the code.
	 */
	readonly requestCode: (
		email: string,
		browserName?: string,
		/** Asked for on the dashboard at this host, rather than in Papaya */
		webHost?: string,
	) => Effect.Effect<
		{ readonly pending: string; readonly expires: number },
		InvalidInput | TooManyRequests | EmailError
	>
	/** Check a code; if it's right, sign this browser in and return its new token, once */
	readonly verifyCode: (input: {
		readonly pending: string
		readonly code: string
		readonly browserId: string
		readonly browserName: string
	}) => Effect.Effect<
		{ readonly token: string; readonly caller: Caller },
		CodeRejected | InvalidInput
	>
	readonly authenticate: (token: string) => Effect.Effect<Caller | undefined>
	/** Check a code; if it's right, start a session on the dashboard and return its secret, once */
	readonly startWebSession: (input: {
		readonly pending: string
		readonly code: string
		readonly userAgent?: string | undefined
	}) => Effect.Effect<{ readonly session: string; readonly user: User }, CodeRejected>
	/** Who a dashboard session belongs to; it lasts 30 days from when it was last used */
	readonly authenticateWeb: (session: string) => Effect.Effect<User | undefined>
	readonly endWebSession: (session: string) => Effect.Effect<void>
	/** Revoke a browser's token: it stops at once. Its pushes stay, for its other browsers to see. */
	readonly revokeBrowser: (userId: string, browserId: string) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()('papaya-sync/Accounts') {}

export const make = (options: { readonly now?: () => number } = {}) =>
	Effect.gen(function* () {
		const sql = yield* Db
		const email = yield* Email.Service
		const now = options.now ?? Date.now

		const findUser = (raw: string) =>
			Effect.sync(() =>
				sql.get<User>(
					'SELECT id, email FROM user WHERE email = ? AND removed IS NULL',
					normalizeEmail(raw),
				),
			)

		const cleanup = () => sql.run('DELETE FROM code WHERE expires <= ?', now())

		const requestCode: Interface['requestCode'] = (raw, browserName, webHost) =>
			Effect.gen(function* () {
				const address = normalizeEmail(raw)
				if (!validEmail(address))
					return yield* new InvalidInput({ message: 'Enter an email address' })
				// A setup problem is the same for every address, so saying so reveals nothing
				if (!email.ready)
					return yield* new EmailError({ message: "Sign-in email isn't set up yet" })
				cleanup()
				const at = now()
				const recent = sql.get<{ count: number }>(
					'SELECT COUNT(*) AS count FROM code WHERE email = ? AND created > ?',
					address,
					at - CODE_TTL,
				)
				if ((recent?.count ?? 0) >= CODES_PER_ADDRESS)
					return yield* new TooManyRequests({
						message: 'Too many codes for this address; try again in a few minutes',
					})
				const user = yield* findUser(address)
				const pending = secret()
				const code = generateCode()
				sql.run(
					'INSERT INTO code (pending_hash, email, user_id, code_hash, created, expires) VALUES (?, ?, ?, ?, ?, ?)',
					hash(pending),
					address,
					user?.id ?? null,
					hash(`${pending}:${code}`),
					at,
					at + CODE_TTL,
				)
				if (user) {
					// In the background, so a listed address answers no slower than one off the list
					yield* email
						.send(codeMessage(address, code, whereOf(browserName, webHost)))
						.pipe(
							Effect.match({
								onFailure: (error) =>
									Log.warn('sign-in email failed', { reason: error.message }),
								// Resend's id finds the message in its dashboard; the code is never logged
								onSuccess: (id) =>
									Log.info('sign-in email sent', { to: address, id }),
							}),
							Effect.forkDetach,
						)
				}
				return { pending, expires: at + CODE_TTL }
			})

		/** Whose code this is, if it's right: once, and only for the request it was sent for */
		const checkCode = (pending: string, code: string) =>
			Effect.gen(function* () {
				const key = hash(pending)
				const row = sql.get<{
					user_id: string | null
					code_hash: string
					attempts: number
					expires: number
				}>(
					'SELECT user_id, code_hash, attempts, expires FROM code WHERE pending_hash = ?',
					key,
				)
				if (!row || row.expires <= now()) {
					sql.run('DELETE FROM code WHERE pending_hash = ?', key)
					return yield* new CodeRejected({
						message: 'This code has expired; ask for a new one',
						final: true,
					})
				}
				const burnt = new CodeRejected({
					message: 'Too many wrong codes; ask for a new one',
					final: true,
				})
				if (row.attempts >= MAX_ATTEMPTS) return yield* burnt
				const right =
					row.user_id !== null &&
					same(row.code_hash, hash(`${pending}:${sanitizeCode(code)}`))
				if (!right) {
					// Kept, unusable, until it expires, so it still counts against the address's five
					sql.run('UPDATE code SET attempts = attempts + 1 WHERE pending_hash = ?', key)
					if (row.attempts + 1 >= MAX_ATTEMPTS) return yield* burnt
					return yield* new CodeRejected({
						message: "That code isn't right; try again",
						final: false,
					})
				}
				sql.run('DELETE FROM code WHERE pending_hash = ?', key)
				const user = sql.get<User>(
					'SELECT id, email FROM user WHERE id = ? AND removed IS NULL',
					row.user_id!,
				)
				if (!user)
					return yield* new CodeRejected({
						message: 'This address can no longer sign in',
						final: true,
					})
				return user
			})

		const verifyCode: Interface['verifyCode'] = (input) =>
			Effect.gen(function* () {
				if (!validBrowserId(input.browserId))
					return yield* new InvalidInput({
						message: "That isn't a browser id Papaya makes",
					})
				const user = yield* checkCode(input.pending, input.code)
				const token = `${TOKEN_PREFIX}${secret()}`
				const name = cleanName(input.browserName)
				const at = now()
				// Signing in again as the same browser (after a revoke, say) keeps its pushes
				sql.run(
					`INSERT INTO browser (user_id, id, name, token_hash, created, signed_in, last_seen)
					 VALUES (?, ?, ?, ?, ?, ?, ?)
					 ON CONFLICT (user_id, id) DO UPDATE SET
					   name = excluded.name, token_hash = excluded.token_hash,
					   signed_in = excluded.signed_in, last_seen = excluded.last_seen, revoked = NULL`,
					user.id,
					input.browserId,
					name,
					hash(token),
					at,
					at,
					at,
				)
				Log.info('browser signed in', { user: user.email, browser: input.browserId })
				return {
					token,
					caller: {
						userId: user.id,
						email: user.email,
						browserId: input.browserId,
						browserName: name,
					},
				}
			})

		const authenticate: Interface['authenticate'] = (token) =>
			Effect.sync(() => {
				if (!token.startsWith(TOKEN_PREFIX)) return undefined
				const row = sql.get<{
					user_id: string
					id: string
					name: string
					last_seen: number
					email: string
				}>(
					`SELECT b.user_id, b.id, b.name, b.last_seen, u.email
					 FROM browser b JOIN user u ON u.id = b.user_id
					 WHERE b.token_hash = ? AND u.removed IS NULL`,
					hash(token),
				)
				if (!row) return undefined
				const at = now()
				if (at - row.last_seen > SEEN_EVERY)
					sql.run(
						'UPDATE browser SET last_seen = ? WHERE user_id = ? AND id = ?',
						at,
						row.user_id,
						row.id,
					)
				return {
					userId: row.user_id,
					email: row.email,
					browserId: row.id,
					browserName: row.name,
				}
			})

		const startWebSession: Interface['startWebSession'] = (input) =>
			Effect.gen(function* () {
				const user = yield* checkCode(input.pending, input.code)
				const session = secret()
				const at = now()
				sql.run('DELETE FROM web_session WHERE expires <= ?', at)
				sql.run(
					`INSERT INTO web_session (id, user_id, token_hash, created, last_seen, expires, user_agent)
					 VALUES (?, ?, ?, ?, ?, ?, ?)`,
					`web_${secret(9)}`,
					user.id,
					hash(session),
					at,
					at,
					at + WEB_SESSION_TTL,
					input.userAgent?.slice(0, 300) ?? null,
				)
				Log.info('signed in on the dashboard', { user: user.email })
				return { session, user }
			})

		const authenticateWeb: Interface['authenticateWeb'] = (session) =>
			Effect.sync(() => {
				const row = sql.get<{
					id: string
					last_seen: number
					expires: number
					user_id: string
					email: string
				}>(
					`SELECT w.id, w.last_seen, w.expires, u.id AS user_id, u.email
					 FROM web_session w JOIN user u ON u.id = w.user_id
					 WHERE w.token_hash = ? AND u.removed IS NULL`,
					hash(session),
				)
				if (!row) return undefined
				const at = now()
				if (row.expires <= at) {
					sql.run('DELETE FROM web_session WHERE id = ?', row.id)
					return undefined
				}
				// Sliding: 30 days from when it was last used, written at most once a minute
				if (at - row.last_seen > SEEN_EVERY)
					sql.run(
						'UPDATE web_session SET last_seen = ?, expires = ? WHERE id = ?',
						at,
						at + WEB_SESSION_TTL,
						row.id,
					)
				return { id: row.user_id, email: row.email }
			})

		const endWebSession: Interface['endWebSession'] = (session) =>
			Effect.sync(
				() => void sql.run('DELETE FROM web_session WHERE token_hash = ?', hash(session)),
			)

		const revokeBrowser: Interface['revokeBrowser'] = (userId, browserId) =>
			Effect.sync(
				() =>
					sql.run(
						'UPDATE browser SET token_hash = NULL, revoked = ? WHERE user_id = ? AND id = ? AND token_hash IS NOT NULL',
						now(),
						userId,
						browserId,
					).changes > 0,
			)

		const userInfo = (row: {
			email: string
			created: number
			removed: number | null
		}): UserInfo => ({
			email: row.email,
			created: iso(row.created),
			...(row.removed ? { removed: iso(row.removed) } : {}),
		})

		return Service.of({
			users: Effect.sync(() =>
				sql
					.all<{
						email: string
						created: number
						removed: number | null
					}>('SELECT email, created, removed FROM user ORDER BY email')
					.map(userInfo),
			),
			addUser: (raw) =>
				Effect.gen(function* () {
					const address = normalizeEmail(raw)
					if (!validEmail(address))
						return yield* new InvalidInput({
							message: `Not an email address: "${raw}"`,
						})
					sql.run(
						`INSERT INTO user (id, email, created) VALUES (?, ?, ?)
						 ON CONFLICT (email) DO UPDATE SET removed = NULL`,
						`usr_${secret(9)}`,
						address,
						now(),
					)
					return userInfo(
						sql.get<{ email: string; created: number; removed: number | null }>(
							'SELECT email, created, removed FROM user WHERE email = ?',
							address,
						)!,
					)
				}),
			removeUser: (raw) =>
				Effect.sync(() =>
					sql.transaction(() => {
						const user = sql.get<User>(
							'SELECT id, email FROM user WHERE email = ? AND removed IS NULL',
							normalizeEmail(raw),
						)
						if (!user) return { removed: false, signedOut: 0 }
						const at = now()
						sql.run('UPDATE user SET removed = ? WHERE id = ?', at, user.id)
						sql.run('DELETE FROM code WHERE user_id = ?', user.id)
						sql.run('DELETE FROM web_session WHERE user_id = ?', user.id)
						const { changes } = sql.run(
							'UPDATE browser SET token_hash = NULL, revoked = ? WHERE user_id = ? AND token_hash IS NOT NULL',
							at,
							user.id,
						)
						return { removed: true, signedOut: changes }
					}),
				),
			findUser,
			requestCode,
			verifyCode,
			authenticate,
			startWebSession,
			authenticateWeb,
			endWebSession,
			revokeBrowser,
		})
	})

export const layer = (options?: { readonly now?: () => number }) =>
	Layer.effect(Service, make(options))
