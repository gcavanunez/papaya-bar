/**
 * Who may reach the service at home: this machine, and with `remote: tailnet`
 * the devices on your tailnet. Behind Caddy the check applies to the client Caddy names in
 * X-Forwarded-For, believed only from Caddy's own (pinned) address. Anything else is refused
 * before sign-in is even looked at. A Cloudflare deployment has no tailnet and skips this.
 */
export interface Policy {
	readonly remote: 'none' | 'tailnet'
	/** Reverse proxies (such as Caddy) whose X-Forwarded-For names the real client */
	readonly proxies?: ReadonlyArray<Range>
}

const IPV4_MAPPED = /^::ffff:/i

const ipv4 = (address: string) => {
	const parts = address.replace(IPV4_MAPPED, '').split('.').map(Number)
	return parts.length === 4 &&
		parts.every((part) => Number.isInteger(part) && part >= 0 && part < 256)
		? parts
		: undefined
}

export const isLoopback = (address: string) => {
	if (address === '::1') return true
	const parts = ipv4(address)
	return parts !== undefined && parts[0] === 127
}

/** Tailscale assigns 100.64.0.0/10 and fd7a:115c:a1e0::/48 */
export const isTailnet = (address: string) => {
	const parts = ipv4(address)
	if (parts) return parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127
	return address.toLowerCase().startsWith('fd7a:115c:a1e0:')
}

export const allowedPeer = (address: string | undefined, policy: Policy) => {
	if (address === undefined) return false
	if (isLoopback(address)) return true
	return policy.remote === 'tailnet' && isTailnet(address)
}

/** One IPv4 or IPv6 address, or an IPv4 network such as `172.19.0.0/16` */
export type Range =
	| { readonly kind: 'ipv4'; readonly base: number; readonly bits: number }
	| { readonly kind: 'exact'; readonly address: string }

const ipv4Number = (parts: ReadonlyArray<number>) =>
	((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0

export const parseRange = (range: string): Range | undefined => {
	const [address, bits, extra] = range.trim().split('/')
	if (!address || extra !== undefined) return undefined
	const parts = ipv4(address)
	if (parts) {
		const size = bits === undefined ? 32 : Number(bits)
		if (!Number.isInteger(size) || size < 0 || size > 32) return undefined
		return { kind: 'ipv4', base: ipv4Number(parts), bits: size }
	}
	if (bits !== undefined || !address.includes(':')) return undefined
	return { kind: 'exact', address: address.toLowerCase() }
}

const inRange = (address: string, range: Range) => {
	if (range.kind === 'exact') return address.toLowerCase() === range.address
	const parts = ipv4(address)
	if (!parts) return false
	const mask = range.bits === 0 ? 0 : (~0 << (32 - range.bits)) >>> 0
	return (ipv4Number(parts) & mask) >>> 0 === (range.base & mask) >>> 0
}

/** Whether the connection comes from a trusted proxy, whose X-Forwarded-* headers count */
export const isTrustedProxy = (peer: string | undefined, policy: Policy) =>
	peer !== undefined && (policy.proxies ?? []).some((range) => inRange(peer, range))

/** The client a proxy forwarded: the last X-Forwarded-For entry, the one the proxy wrote */
export const forwardedClient = (header: string | null | undefined) =>
	header?.split(',').at(-1)?.trim() || undefined

/**
 * The address the network rule applies to. A request from a trusted proxy is checked by the
 * client it names; without the header, by the proxy's own address (which a Docker proxy
 * fails). Anyone else's X-Forwarded-For is ignored.
 */
export const clientAddress = (
	peer: string | undefined,
	forwardedFor: string | null | undefined,
	policy: Policy,
) => (isTrustedProxy(peer, policy) ? (forwardedClient(forwardedFor) ?? peer) : peer)
