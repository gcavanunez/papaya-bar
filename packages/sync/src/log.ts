/**
 * One JSON line per event on stderr, which systemd keeps in the journal. Never given a
 * secret: no codes, tokens or keys.
 */
type Level = 'info' | 'warn' | 'error'

let quiet = false

/** Tests and the CLI's own commands keep stderr for what they print */
export const setQuiet = (value: boolean) => void (quiet = value)

function write(level: Level, message: string, fields: Record<string, unknown> = {}) {
	if (quiet) return
	process.stderr.write(
		`${JSON.stringify({ at: new Date().toISOString(), level, message, ...fields })}\n`,
	)
}

export const info = (message: string, fields?: Record<string, unknown>) =>
	write('info', message, fields)
export const warn = (message: string, fields?: Record<string, unknown>) =>
	write('warn', message, fields)
export const error = (message: string, fields?: Record<string, unknown>) =>
	write('error', message, fields)
