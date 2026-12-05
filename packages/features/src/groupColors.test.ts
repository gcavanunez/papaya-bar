import { describe, expect, it } from 'vitest'
import { GROUP_COLOR_NAMES, chromeGroupHex, groupDot, groupHex } from './groupColors'

describe('group colors', () => {
	it("are Chrome's nine, in Chrome's order", () => {
		expect(GROUP_COLOR_NAMES).toEqual([
			'grey',
			'blue',
			'red',
			'yellow',
			'green',
			'pink',
			'purple',
			'cyan',
			'orange',
		])
	})

	it('show each color in both palettes', () => {
		expect(groupDot('blue')).toBe('bg-blue-500')
		expect(groupHex('blue')).toBe('#3b82f6')
		expect(chromeGroupHex('blue')).toBe('#93B3F2')
	})

	it("show grey for a color that isn't Chrome's, or none", () => {
		for (const color of [undefined, '', 'teal', 'toString', '__proto__']) {
			expect(groupDot(color)).toBe('bg-slate-400')
			expect(groupHex(color)).toBe('#94a3b8')
			expect(chromeGroupHex(color)).toBe('#DADCE0')
		}
	})
})
