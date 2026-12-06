import { HttpApiMiddleware } from 'effect/http-api'
import { Forbidden, Unauthorized } from './errors'

/**
 * Declared here so the contract carries what the server's front door can answer for any
 * endpoint: 401 (not signed in) and 403 (another network, another site, or the dashboard
 * asking for what only a browser may do). The server checks before routing.
 */
export class Authorization extends HttpApiMiddleware.Service<Authorization>()(
	'@papaya/Authorization',
	{ error: [Unauthorized, Forbidden] },
) {}
