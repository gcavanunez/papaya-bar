/**
 * The colors a tab group, or a session, can have: Chrome's nine, by name, and how Papaya
 * shows each. Two palettes, for now:
 * - Papaya's own dots (Tailwind's 500s), on the Sessions pages, the side panel, ⌘K and Smart
 *   group: `dot` as a class, `hex` where Tailwind can't reach (the palette drawn inside web
 *   pages);
 * - Chrome's own colors (`chrome`), where Papaya mirrors Chrome: the tab list and the group
 *   dialog.
 * In Chrome's order, as its own color picker lists them.
 */
export const GROUP_COLOR_STYLES = {
	grey: { dot: 'bg-slate-400', hex: '#94a3b8', chrome: '#DADCE0' },
	blue: { dot: 'bg-blue-500', hex: '#3b82f6', chrome: '#93B3F2' },
	red: { dot: 'bg-red-500', hex: '#ef4444', chrome: '#E49086' },
	yellow: { dot: 'bg-yellow-500', hex: '#eab308', chrome: '#F7D775' },
	green: { dot: 'bg-green-500', hex: '#22c55e', chrome: '#91C799' },
	pink: { dot: 'bg-pink-500', hex: '#ec4899', chrome: '#F091C8' },
	purple: { dot: 'bg-purple-500', hex: '#a855f7', chrome: '#BC8CF2' },
	cyan: { dot: 'bg-cyan-500', hex: '#06b6d4', chrome: '#90D7E9' },
	orange: { dot: 'bg-orange-500', hex: '#f97316', chrome: '#F0B07A' },
} as const

export type GroupColorName = keyof typeof GROUP_COLOR_STYLES

export const GROUP_COLOR_NAMES = Object.keys(GROUP_COLOR_STYLES) as GroupColorName[]

/** A color's styles; grey for one that isn't Chrome's */
const styleOf = (color?: string) =>
	color && Object.hasOwn(GROUP_COLOR_STYLES, color)
		? GROUP_COLOR_STYLES[color as GroupColorName]
		: GROUP_COLOR_STYLES.grey

/** Papaya's dot for a color, as a Tailwind class */
export const groupDot = (color?: string) => styleOf(color).dot
/** Papaya's dot for a color, as a value, where Tailwind can't reach */
export const groupHex = (color?: string) => styleOf(color).hex
/** The color Chrome paints a group in */
export const chromeGroupHex = (color?: string) => styleOf(color).chrome
