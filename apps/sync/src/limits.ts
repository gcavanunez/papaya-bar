/** A sliding-window limit per key, in memory: enough for one service */
export function rateLimiter() {
	const hits = new Map<string, number[]>()
	return (key: string, max: number, windowMs: number, now = Date.now()) => {
		if (hits.size > 10_000) hits.clear()
		const recent = (hits.get(key) ?? []).filter((at) => at > now - windowMs)
		const allowed = recent.length < max
		if (allowed) recent.push(now)
		hits.set(key, recent)
		return allowed
	}
}
