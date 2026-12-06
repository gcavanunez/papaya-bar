import { Schema } from 'effect'

/**
 * What can go wrong, each with its HTTP status. The messages are written for the person:
 * Papaya and the dashboard show them as they are.
 */

export class InvalidInput extends Schema.TaggedError<InvalidInput>()(
	'InvalidInput',
	{ message: Schema.String },
	{ httpApiStatus: 400 },
) {}

/** `final`: the code is gone (expired, used up); ask for a new one rather than retyping it */
export class CodeRejected extends Schema.TaggedError<CodeRejected>()(
	'CodeRejected',
	{ message: Schema.String, final: Schema.Boolean },
	{ httpApiStatus: 400 },
) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
	'Unauthorized',
	{ message: Schema.String },
	{ httpApiStatus: 401 },
) {}

/** Not from here: another network, another site, or the dashboard asking to push */
export class Forbidden extends Schema.TaggedError<Forbidden>()(
	'Forbidden',
	{ message: Schema.String },
	{ httpApiStatus: 403 },
) {}

export class NotFound extends Schema.TaggedError<NotFound>()(
	'NotFound',
	{ message: Schema.String },
	{ httpApiStatus: 404 },
) {}

/**
 * A push whose parent isn't the browser's latest push: something else pushed as this browser
 * since (a copied profile, say), as git refuses a push that isn't a fast-forward
 */
export class StalePush extends Schema.TaggedError<StalePush>()(
	'StalePush',
	{ message: Schema.String, head: Schema.NullOr(Schema.String) },
	{ httpApiStatus: 409 },
) {}

/** A push that refers to saved tabs not uploaded yet; upload them and commit again */
export class MissingEntries extends Schema.TaggedError<MissingEntries>()(
	'MissingEntries',
	{ message: Schema.String, missing: Schema.Array(Schema.String) },
	{ httpApiStatus: 409 },
) {}

export class TooLarge extends Schema.TaggedError<TooLarge>()(
	'TooLarge',
	{ message: Schema.String },
	{ httpApiStatus: 413 },
) {}

export class TooManyRequests extends Schema.TaggedError<TooManyRequests>()(
	'TooManyRequests',
	{ message: Schema.String },
	{ httpApiStatus: 429 },
) {}

/** The sign-in email couldn't be sent */
export class EmailError extends Schema.TaggedError<EmailError>()(
	'EmailError',
	{ message: Schema.String },
	{ httpApiStatus: 502 },
) {}

export type ApiError =
	| InvalidInput
	| CodeRejected
	| Unauthorized
	| Forbidden
	| NotFound
	| StalePush
	| MissingEntries
	| TooLarge
	| TooManyRequests
	| EmailError
