import { Effect, Layer, ManagedRuntime } from 'effect'
import * as Accounts from '../src/accounts'
import * as Email from '../src/email'
import * as Log from '../src/log'
import * as Pushes from '../src/pushes'
import { Db } from '../src/sql'
import { openSql } from '../src/sql-bun'

Log.setQuiet(true)

/** The services on a fresh in-memory database, with a clock the test moves and a mailbox it reads */
export function testServices() {
	let at = Date.parse('2026-11-29T12:00:00Z')
	const sent: Email.Message[] = []
	const sql = openSql(':memory:')
	const email: Email.Interface = {
		ready: true,
		send: (message) => Effect.sync(() => void sent.push(message)).pipe(Effect.as(undefined)),
	}
	const now = () => at
	const layer = Layer.mergeAll(Accounts.layer({ now }), Pushes.layer({ now })).pipe(
		Layer.provide(Layer.succeed(Email.Service, email)),
		Layer.provide(Layer.succeed(Db, sql)),
	)
	const runtime = ManagedRuntime.make(layer)
	return {
		sql,
		sent,
		advance: (ms: number) => void (at += ms),
		run: <A, E>(effect: Effect.Effect<A, E, Accounts.Service | Pushes.Service>) =>
			runtime.runPromise(effect),
		/** The error an effect fails with */
		fail: <A, E>(effect: Effect.Effect<A, E, Accounts.Service | Pushes.Service>) =>
			runtime.runPromise(Effect.flip(effect)),
	}
}

const read = new WeakMap<Email.Message[], number>()

/**
 * The code in the next email not read yet. It's sent in the background, so it may take a
 * moment to arrive.
 */
export async function lastCode(sent: Email.Message[]): Promise<string> {
	const seen = () => read.get(sent) ?? 0
	if (sent.length < seen()) read.set(sent, sent.length)
	for (let i = 0; i < 100 && sent.length <= seen(); i++) await Bun.sleep(5)
	read.set(sent, sent.length)
	const subject = sent.at(-1)?.subject ?? ''
	const code = /^(\S+) is your Papaya sign-in code$/.exec(subject)?.[1]
	if (!code) throw new Error(`No code was emailed (last subject: ${subject})`)
	return code
}

export const tabs = (...urls: string[]) => ({
	tabs: urls.map((url) => ({
		url,
		title: url,
		favIconUrl: '',
		windowId: 1,
		groupId: -1,
		active: false,
	})),
	groups: [],
	windows: [{ id: 1 }],
})
