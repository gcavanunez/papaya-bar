/**
 * What can go wrong, each answered with its own HTTP status: the API's errors
 * (`@papaya/protocol/errors`), which the services fail with as they are.
 */
export {
	CodeRejected,
	EmailError,
	Forbidden,
	InvalidInput,
	MissingEntries,
	NotFound,
	StalePush,
	TooLarge,
	TooManyRequests,
	Unauthorized,
	type ApiError,
} from '@papaya/protocol/errors'
