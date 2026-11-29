import { describe, expect, test } from 'bun:test'
import { Effect } from 'effect'
import * as Accounts from '../src/accounts'
import { lastCode, testServices } from './support'

const MINUTE = 60_000
const BROWSER = { browserId: 'b-mac', browserName: 'Chrome on macOS' }

/** Ask for a code and type it, as a browser would */
async function signIn(
	t: ReturnType<typeof testServices>,
	email = 'me@example.com',
	browser = BROWSER,
) {
	const { pending } = await t.run(
		Effect.flatMap(Accounts.Service, (a) => a.requestCode(email, browser.browserName)),
	)
	const code = await lastCode(t.sent)
	return t.run(
		Effect.flatMap(Accounts.Service, (a) => a.verifyCode({ pending, code, ...browser })),
	)
}

const addUser = (t: ReturnType<typeof testServices>, email = 'me@example.com') =>
	t.run(Effect.flatMap(Accounts.Service, (a) => a.addUser(email)))

describe('signing in', () => {
	test('a code emailed to someone on the list signs this browser in with a token of its own', async () => {
		const t = testServices()
		await addUser(t, 'Me@Example.com ')
		const { token, caller } = await signIn(t)
		expect(token).toMatch(/^pb_[A-Za-z0-9_-]{43}$/)
		expect(caller).toMatchObject({ email: 'me@example.com', ...BROWSER })
		expect(t.sent[0]!.to).toBe('me@example.com')
		expect(t.sent[0]!.text).toContain('in Papaya on Chrome on macOS')
		const found = await t.run(Effect.flatMap(Accounts.Service, (a) => a.authenticate(token)))
		expect(found).toEqual(caller)
		// Only the token's hash is stored
		const stored = t.sql.all<{ token_hash: string }>('SELECT token_hash FROM browser')
		expect(stored).toEqual([{ token_hash: Accounts.hash(token) }])
		expect(JSON.stringify(t.sql.all('SELECT * FROM browser'))).not.toContain(token.slice(3))
	})

	test('an address off the list gets the same answer, and no email', async () => {
		const t = testServices()
		await addUser(t)
		const listed = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
		)
		await lastCode(t.sent)
		const unlisted = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('nobody@example.com')),
		)
		expect(Object.keys(unlisted).sort()).toEqual(Object.keys(listed).sort())
		await Bun.sleep(20)
		expect(t.sent.map((m) => m.to)).toEqual(['me@example.com'])
		// And no code can sign it in
		const error = await t.fail(
			Effect.flatMap(Accounts.Service, (a) =>
				a.verifyCode({ pending: unlisted.pending, code: '000000', ...BROWSER }),
			),
		)
		expect(error).toMatchObject({ _tag: 'CodeRejected', final: false })
	})

	test('five wrong codes burn it, and misread letters are forgiven', async () => {
		const t = testServices()
		await addUser(t)
		const { pending } = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
		)
		const code = await lastCode(t.sent)
		const verify = (typed: string) =>
			t.fail(
				Effect.flatMap(Accounts.Service, (a) =>
					a.verifyCode({ pending, code: typed, ...BROWSER }),
				),
			)
		for (let i = 0; i < 4; i++) expect(await verify('ZZZZZZ')).toMatchObject({ final: false })
		expect(await verify('ZZZZZZ')).toMatchObject({
			final: true,
			message: expect.stringMatching(/Too many/),
		})
		// Even the right code is refused now
		expect(await verify(code)).toMatchObject({ final: true })

		// A burnt code still counts against the address until it expires
		expect(t.sql.all('SELECT attempts FROM code')).toEqual([{ attempts: 5 }])

		// A fresh code, typed in lower case with a dash, O for 0 and I for 1
		const latest = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
		)
		const typed = (await lastCode(t.sent))
			.replaceAll('0', 'o')
			.replaceAll('1', 'i')
			.toLowerCase()
		const signedIn = await t.run(
			Effect.flatMap(Accounts.Service, (a) =>
				a.verifyCode({
					pending: latest.pending,
					code: `${typed.slice(0, 3)}-${typed.slice(3)}`,
					...BROWSER,
				}),
			),
		)
		expect(signedIn.caller.email).toBe('me@example.com')
	})

	test('a code lasts 15 minutes and works once; five codes per address per 15 minutes', async () => {
		const t = testServices()
		await addUser(t)
		const { pending } = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
		)
		const code = await lastCode(t.sent)
		t.advance(15 * MINUTE)
		expect(
			await t.fail(
				Effect.flatMap(Accounts.Service, (a) =>
					a.verifyCode({ pending, code, ...BROWSER }),
				),
			),
		).toMatchObject({
			_tag: 'CodeRejected',
			final: true,
			message: expect.stringMatching(/expired/),
		})

		for (let i = 0; i < 5; i++)
			await t.run(Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')))
		expect(
			await t.fail(Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com'))),
		).toMatchObject({ _tag: 'TooManyRequests' })
		t.advance(15 * MINUTE + 1)
		const again = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
		)
		const fresh = await lastCode(t.sent)
		await t.run(
			Effect.flatMap(Accounts.Service, (a) =>
				a.verifyCode({ pending: again.pending, code: fresh, ...BROWSER }),
			),
		)
		// Used once: the same code again is gone
		expect(
			await t.fail(
				Effect.flatMap(Accounts.Service, (a) =>
					a.verifyCode({ pending: again.pending, code: fresh, ...BROWSER }),
				),
			),
		).toMatchObject({ final: true })
	})

	test('a code only redeems the request it was sent for', async () => {
		const t = testServices()
		await addUser(t)
		await t.run(Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')))
		const code = await lastCode(t.sent)
		const other = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')),
		)
		const otherCode = await lastCode(t.sent)
		if (otherCode === code) return // one chance in a billion
		expect(
			await t.fail(
				Effect.flatMap(Accounts.Service, (a) =>
					a.verifyCode({ pending: other.pending, code, ...BROWSER }),
				),
			),
		).toMatchObject({ _tag: 'CodeRejected', final: false })
	})

	test('no email set up says so, the same for every address', async () => {
		const t = testServices()
		const error = await t.fail(
			Effect.flatMap(Accounts.Service, (a) =>
				a.verifyCode({ pending: 'x', code: 'y', browserId: 'bad id!', browserName: '' }),
			),
		)
		expect(error).toMatchObject({ _tag: 'InvalidInput' })
		expect(
			await t.fail(Effect.flatMap(Accounts.Service, (a) => a.requestCode('not an address'))),
		).toMatchObject({ _tag: 'InvalidInput' })
	})
})

describe('signing out', () => {
	test('a revoked browser stops at once, and signing in again as it keeps it', async () => {
		const t = testServices()
		await addUser(t)
		const first = await signIn(t)
		const revoked = await t.run(
			Effect.flatMap(Accounts.Service, (a) =>
				a.revokeBrowser(first.caller.userId, BROWSER.browserId),
			),
		)
		expect(revoked).toBe(true)
		expect(
			await t.run(Effect.flatMap(Accounts.Service, (a) => a.authenticate(first.token))),
		).toBeUndefined()
		const second = await signIn(t)
		expect(second.token).not.toBe(first.token)
		expect(t.sql.all('SELECT id, revoked FROM browser')).toEqual([
			{ id: 'b-mac', revoked: null },
		])
	})

	test('removing someone signs out their browsers; adding them again lets them back in', async () => {
		const t = testServices()
		await addUser(t)
		const { token } = await signIn(t)
		await signIn(t, 'me@example.com', {
			browserId: 'b-linux',
			browserName: 'Chromium on Linux',
		})
		const removed = await t.run(
			Effect.flatMap(Accounts.Service, (a) => a.removeUser('me@example.com')),
		)
		expect(removed).toEqual({ removed: true, signedOut: 2 })
		expect(
			await t.run(Effect.flatMap(Accounts.Service, (a) => a.authenticate(token))),
		).toBeUndefined()
		// Now off the list: a code request sends nothing
		t.sent.length = 0
		await t.run(Effect.flatMap(Accounts.Service, (a) => a.requestCode('me@example.com')))
		await Bun.sleep(20)
		expect(t.sent).toEqual([])
		await addUser(t)
		const back = await signIn(t)
		expect(back.caller.email).toBe('me@example.com')
		expect(t.sql.all<{ n: number }>('SELECT COUNT(*) AS n FROM user')[0]!.n).toBe(1)
	})
})
