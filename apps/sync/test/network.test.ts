import { describe, expect, test } from 'bun:test'
import { allowedPeer, clientAddress, isTailnet, parseRange } from '../src/network'

const caddy = { remote: 'tailnet' as const, proxies: [parseRange('172.19.255.250')!] }

describe('who may reach the service', () => {
	test('this machine always; the tailnet only when remote is tailnet', () => {
		expect(allowedPeer('127.0.0.1', { remote: 'none' })).toBe(true)
		expect(allowedPeer('::1', { remote: 'none' })).toBe(true)
		expect(allowedPeer('::ffff:127.0.0.1', { remote: 'none' })).toBe(true)
		expect(allowedPeer('100.110.238.104', { remote: 'none' })).toBe(false)
		expect(allowedPeer('100.110.238.104', { remote: 'tailnet' })).toBe(true)
		expect(allowedPeer('fd7a:115c:a1e0::1', { remote: 'tailnet' })).toBe(true)
		expect(allowedPeer('8.8.8.8', { remote: 'tailnet' })).toBe(false)
		expect(allowedPeer('192.168.1.20', { remote: 'tailnet' })).toBe(false)
		expect(allowedPeer(undefined, { remote: 'tailnet' })).toBe(false)
	})

	test("the tailnet is Tailscale's ranges and nothing near them", () => {
		expect(isTailnet('100.64.0.1')).toBe(true)
		expect(isTailnet('100.127.255.254')).toBe(true)
		expect(isTailnet('100.63.255.255')).toBe(false)
		expect(isTailnet('100.128.0.1')).toBe(false)
	})

	test("Caddy's X-Forwarded-For counts, and only Caddy's", () => {
		// Caddy forwarding a tailnet device, then one from the internet
		expect(clientAddress('172.19.255.250', '100.101.102.103', caddy)).toBe('100.101.102.103')
		expect(allowedPeer(clientAddress('172.19.255.250', '8.8.8.8', caddy), caddy)).toBe(false)
		// The last entry is the one Caddy wrote; what the client claimed before it is ignored
		expect(clientAddress('172.19.255.250', '100.100.1.1, 8.8.8.8', caddy)).toBe('8.8.8.8')
		// Caddy without the header is judged by its own Docker address, which fails
		expect(allowedPeer(clientAddress('172.19.255.250', null, caddy), caddy)).toBe(false)
		// Anyone else naming a client is judged by their own address
		expect(clientAddress('8.8.8.8', '127.0.0.1', caddy)).toBe('8.8.8.8')
	})

	test('ranges', () => {
		expect(parseRange('172.19.0.0/16')).toEqual({ kind: 'ipv4', base: 0xac130000, bits: 16 })
		expect(parseRange('fd7a::1')).toEqual({ kind: 'exact', address: 'fd7a::1' })
		expect(parseRange('nonsense')).toBeUndefined()
		expect(parseRange('10.0.0.0/33')).toBeUndefined()
	})
})
