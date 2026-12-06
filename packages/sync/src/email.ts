import { Context, Effect, Layer } from 'effect'
import { EmailError } from './errors'

/**
 * The email seam: sign-in codes go out through Resend, which works the same from a home
 * server and from a Cloudflare Worker. In development and tests they're appended to an outbox file
 * instead, so a code never reaches anyone's inbox or the log.
 */
export interface Message {
	readonly to: string
	readonly subject: string
	readonly text: string
	readonly html: string
}

export interface Interface {
	/** Whether sign-in codes can go out at all */
	readonly ready: boolean
	/** Resolves with the provider's id for the message, when it gives one */
	readonly send: (message: Message) => Effect.Effect<string | undefined, EmailError>
}

export class Service extends Context.Service<Service, Interface>()('papaya-sync/Email') {}

export interface Options {
	/** `Name <address>` on a domain verified in Resend, e.g. `Papaya <papaya@mail.example.com>` */
	readonly from?: string | undefined
	readonly resendApiKey?: string | undefined
	/** Development and tests: append each message to this file (0600) instead of sending it */
	readonly outbox?: string | undefined
}

const resend = (apiKey: string, from: string): Interface => ({
	ready: true,
	send: (message) =>
		Effect.tryPromise({
			try: async () => {
				const response = await fetch('https://api.resend.com/emails', {
					method: 'POST',
					headers: {
						authorization: `Bearer ${apiKey}`,
						'content-type': 'application/json',
					},
					body: JSON.stringify({
						from,
						to: [message.to],
						subject: message.subject,
						text: message.text,
						html: message.html,
					}),
					signal: AbortSignal.timeout(15_000),
				})
				const body = (await response.json().catch(() => null)) as {
					id?: unknown
					message?: unknown
				} | null
				if (!response.ok) {
					const reason = typeof body?.message === 'string' ? `: ${body.message}` : ''
					throw new Error(`Resend answered ${response.status}${reason}`)
				}
				return typeof body?.id === 'string' ? body.id : undefined
			},
			catch: (cause) =>
				new EmailError({ message: cause instanceof Error ? cause.message : String(cause) }),
		}),
})

const outbox = (file: string, from: string): Interface => ({
	ready: true,
	send: (message) =>
		Effect.tryPromise({
			try: async () => {
				const { appendFile, chmod } = await import('node:fs/promises')
				await appendFile(
					file,
					`${JSON.stringify({ from, ...message, sent: Date.now() })}\n`,
					{
						mode: 0o600,
					},
				)
				await chmod(file, 0o600)
				return undefined
			},
			catch: (cause) =>
				new EmailError({ message: `Could not write ${file}: ${String(cause)}` }),
		}),
})

const unavailable: Interface = {
	ready: false,
	send: () =>
		Effect.fail(
			new EmailError({
				message: "Sign-in email isn't set up; run: papaya-sync service email",
			}),
		),
}

export function make(options: Options): Interface {
	const from = options.from ?? 'Papaya <papaya@localhost>'
	if (options.outbox) return outbox(options.outbox, from)
	if (options.resendApiKey && options.from) return resend(options.resendApiKey, options.from)
	return unavailable
}

export const layer = (options: Options) => Layer.succeed(Service, make(options))
