import { Schema } from 'effect'

/**
 * What can go wrong, each answered with its own HTTP status (http.ts). Messages are written
 * for the person: the extension shows them as they are.
 */

export class InvalidInput extends Schema.TaggedError<InvalidInput>()('InvalidInput', {
	message: Schema.String,
}) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()('Unauthorized', {
	message: Schema.String,
}) {}

export class NotFound extends Schema.TaggedError<NotFound>()('NotFound', {
	message: Schema.String,
}) {}

export class TooLarge extends Schema.TaggedError<TooLarge>()('TooLarge', {
	message: Schema.String,
}) {}

export class TooManyRequests extends Schema.TaggedError<TooManyRequests>()('TooManyRequests', {
	message: Schema.String,
}) {}

/** `final`: the code is gone (expired, used up); ask for a new one rather than retyping it */
export class CodeRejected extends Schema.TaggedError<CodeRejected>()('CodeRejected', {
	message: Schema.String,
	final: Schema.Boolean,
}) {}

export class EmailError extends Schema.TaggedError<EmailError>()('EmailError', {
	message: Schema.String,
}) {}

/**
 * A push whose parent isn't the browser's latest push: something else pushed as this browser
 * since (a copied profile, say), as git refuses a push that isn't a fast-forward
 */
export class StalePush extends Schema.TaggedError<StalePush>()('StalePush', {
	message: Schema.String,
	head: Schema.NullOr(Schema.String),
}) {}

/** A push that refers to saved tabs not uploaded yet; upload them and commit again */
export class MissingEntries extends Schema.TaggedError<MissingEntries>()('MissingEntries', {
	message: Schema.String,
	missing: Schema.Array(Schema.String),
}) {}

export type ApiError =
	| InvalidInput
	| Unauthorized
	| NotFound
	| TooLarge
	| TooManyRequests
	| CodeRejected
	| EmailError
	| StalePush
	| MissingEntries
