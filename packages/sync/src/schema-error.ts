import { InvalidInput } from '@papaya/protocol/errors'
import { SchemaErrorMiddleware } from '@papaya/protocol/schema-error'
import { Effect } from 'effect'
import { HttpApiMiddleware } from 'effect/http-api'

const LIMIT = 1024

/**
 * A request that doesn't decode answers with the API's `InvalidInput` and the reason,
 * instead of Effect's empty 400. Not logged: the reason can carry what was sent.
 */
export const schemaErrorLayer = HttpApiMiddleware.layerSchemaErrorTransform(
	SchemaErrorMiddleware,
	(error) => {
		const reason =
			error.cause.message.length > LIMIT
				? `${error.cause.message.slice(0, LIMIT)}…`
				: error.cause.message
		return Effect.fail(
			new InvalidInput({ message: `Invalid ${error.kind.toLowerCase()}: ${reason}` }),
		)
	},
)
