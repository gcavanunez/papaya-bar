import { HttpApiMiddleware } from 'effect/http-api'
import { InvalidInput, TooLarge } from './errors'

/**
 * Declared here so the contract carries the 400 for a request that doesn't decode (and the
 * 413 for one too big to read); the server says what was wrong instead of Effect's empty 400.
 */
export class SchemaErrorMiddleware extends HttpApiMiddleware.Service<SchemaErrorMiddleware>()(
	'@papaya/SchemaError',
	{ error: [InvalidInput, TooLarge] },
) {}
