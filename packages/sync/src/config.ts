import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Schema } from 'effect'
import type { Files } from './paths'

export const DEFAULT_PORT = 28018

/** The dashboard app as built in this checkout: packages/extension/dist-web */
export const DEFAULT_WEB_ROOT = fileURLToPath(new URL('../../extension/dist-web', import.meta.url))

/**
 * `~/.config/papaya-sync/service.json`: how the service listens, who it trusts and how it
 * sends sign-in codes. Kept 0600, since it holds the Resend key.
 */
export const ServiceConfig = Schema.Struct({
	hostname: Schema.optional(Schema.String),
	port: Schema.optional(Schema.Int),
	/** `tailnet` also takes requests from Tailscale addresses; `none`, this machine only */
	remote: Schema.optional(Schema.Literals(['none', 'tailnet'])),
	/** Reverse proxies (addresses or IPv4 ranges) trusted to name the real client in X-Forwarded-For */
	trustedProxies: Schema.optional(Schema.Array(Schema.String)),
	/** Where browsers reach the service, e.g. `https://papaya.nucliuz.com`; shown by `service status` */
	publicUrl: Schema.optional(Schema.String),
	/** Who sign-in codes come from, on a domain verified in Resend */
	emailFrom: Schema.optional(Schema.String),
	resendApiKey: Schema.optional(Schema.String),
	/** The dashboard app's build (packages/extension `build:web`); the checkout's dist-web otherwise */
	webRoot: Schema.optional(Schema.String),
})

export type ServiceConfig = typeof ServiceConfig.Type

export interface Resolved {
	readonly hostname: string
	readonly port: number
	readonly remote: 'none' | 'tailnet'
	readonly trustedProxies: ReadonlyArray<string>
	readonly publicUrl: string | undefined
	readonly emailFrom: string | undefined
	readonly resendApiKey: string | undefined
	readonly webRoot: string
}

export function resolve(config: ServiceConfig): Resolved {
	const remote = config.remote ?? 'none'
	return {
		hostname: config.hostname ?? (remote === 'tailnet' ? '0.0.0.0' : '127.0.0.1'),
		port: config.port ?? DEFAULT_PORT,
		remote,
		trustedProxies: config.trustedProxies ?? [],
		publicUrl: config.publicUrl,
		emailFrom: config.emailFrom,
		resendApiKey: config.resendApiKey,
		webRoot: config.webRoot ?? DEFAULT_WEB_ROOT,
	}
}

export async function readIfExists(file: string): Promise<string | undefined> {
	try {
		return await readFile(file, 'utf8')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
		throw error
	}
}

/** Write JSON readable only by this user, in a folder only this user can open, all at once */
export async function writePrivateJson(file: string, value: unknown): Promise<void> {
	await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
	const temporary = `${file}.${process.pid}.tmp`
	await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
	await chmod(temporary, 0o600)
	await rename(temporary, file)
}

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(ServiceConfig))

/** The service config, or an empty one when there's none yet */
export async function readConfig(files: Files): Promise<ServiceConfig> {
	const raw = await readIfExists(files.serviceConfig)
	if (raw === undefined) return {}
	try {
		return decode(raw)
	} catch (error) {
		throw new Error(`${files.serviceConfig} isn't valid: ${(error as Error).message}`)
	}
}

/** Change some settings, keeping the rest */
export async function updateConfig(
	files: Files,
	patch: Partial<ServiceConfig>,
): Promise<ServiceConfig> {
	const next = { ...(await readConfig(files)), ...patch }
	for (const key of Object.keys(next) as (keyof ServiceConfig)[])
		if (next[key] === undefined) delete next[key]
	await writePrivateJson(files.serviceConfig, next)
	return next
}
