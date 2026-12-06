import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from 'effect/http-api'
import { Authorization } from './authorization'
import {
	CodeRejected,
	EmailError,
	InvalidInput,
	MissingEntries,
	NotFound,
	StalePush,
	TooManyRequests,
} from './errors'
import {
	BrowserInfo,
	Caller,
	LiveTicket,
	CodeSent,
	Entries,
	PushInfo,
	PushInput,
	Pushed,
	ServerInfo,
	SignedIn,
	User,
	Browser,
} from './schema'
import { SchemaErrorMiddleware } from './schema-error'

const doc = (identifier: string, summary: string, description?: string) =>
	OpenApi.annotations({ identifier, summary, ...(description ? { description } : {}) })

const Ids = Schema.Struct({ ids: Schema.Array(Schema.String) })

export const ServerGroup = HttpApiGroup.make('server').add(
	HttpApiEndpoint.get('server.info', '/api/info', { success: ServerInfo }).annotateMerge(
		doc('server.info', 'What this is', 'Answers anyone, signed in or not.'),
	),
)

/** A browser signing in, with a code emailed to you, for a token of its own */
export const AuthGroup = HttpApiGroup.make('auth')
	.add(
		HttpApiEndpoint.post('auth.code', '/api/auth/code', {
			payload: Schema.Struct({
				email: Schema.String,
				browser: Schema.optional(Schema.Struct({ name: Schema.optional(Schema.String) })),
			}),
			success: CodeSent,
			error: [InvalidInput, TooManyRequests, EmailError],
		}).annotateMerge(
			doc(
				'auth.code',
				'Email a sign-in code',
				'Answers the same for any address; only one on the list gets an email. `pending` goes back with the code.',
			),
		),
	)
	.add(
		HttpApiEndpoint.post('auth.verify', '/api/auth/verify', {
			payload: Schema.Struct({
				pending: Schema.String,
				code: Schema.String,
				browser: Browser,
			}),
			success: SignedIn,
			error: [CodeRejected, InvalidInput, TooManyRequests],
		}).annotateMerge(
			doc(
				'auth.verify',
				'Sign a browser in with the code',
				"The browser's token comes back once; send it as `Authorization: Bearer pb_…`.",
			),
		),
	)
	.add(
		HttpApiEndpoint.get('auth.status', '/api/auth', { success: Caller }).annotateMerge(
			doc(
				'auth.status',
				'Who am I',
				'The person, and the browser (none, from the dashboard).',
			),
		),
	)
	.add(
		HttpApiEndpoint.delete('auth.signOut', '/api/auth', {
			success: Schema.Struct({ signedOut: Schema.Boolean }),
		}).annotateMerge(
			doc(
				'auth.signOut',
				'Sign this browser out',
				'Its token stops working; its pushes stay.',
			),
		),
	)

/** The dashboard signing in: the same emailed code, for a cookie */
export const WebGroup = HttpApiGroup.make('web')
	.add(
		HttpApiEndpoint.post('web.code', '/api/web/code', {
			payload: Schema.Struct({ email: Schema.String }),
			success: Schema.Struct({ expires: Schema.String }),
			error: [InvalidInput, TooManyRequests, EmailError],
		}).annotateMerge(
			doc(
				'web.code',
				'Email a code, for the dashboard',
				'Sets the cookie that redeems it. Answers the same for any address.',
			),
		),
	)
	.add(
		HttpApiEndpoint.post('web.verify', '/api/web/verify', {
			payload: Schema.Struct({ code: Schema.String }),
			success: Schema.Struct({ user: User }),
			error: [CodeRejected, InvalidInput, TooManyRequests],
		}).annotateMerge(
			doc(
				'web.verify',
				'Sign the dashboard in with the code',
				'Needs the cookie from web.code. Sets the session cookie, good for 30 days from its last use.',
			),
		),
	)
	.add(
		HttpApiEndpoint.post('web.signOut', '/api/web/sign-out', {
			success: Schema.Struct({}),
		}).annotateMerge(doc('web.signOut', 'Sign the dashboard out')),
	)

export const BrowsersGroup = HttpApiGroup.make('browsers')
	.add(
		HttpApiEndpoint.get('browsers.list', '/api/browsers', {
			success: Schema.Array(BrowserInfo),
		}).annotateMerge(
			doc(
				'browsers.list',
				'Your browsers',
				'Each with its latest push: the one asking first, then by when each last pushed.',
			),
		),
	)
	.add(
		HttpApiEndpoint.delete('browsers.revoke', '/api/browsers/:id', {
			params: { id: Schema.String },
			success: Schema.Struct({ revoked: Schema.Boolean }),
		}).annotateMerge(
			doc('browsers.revoke', 'Sign one of your browsers out', 'At once; its pushes stay.'),
		),
	)
	.add(
		HttpApiEndpoint.get('browsers.pushes', '/api/browsers/:id/pushes', {
			params: { id: Schema.String },
			query: {
				before: Schema.optional(Schema.FiniteFromString).annotate({
					description: 'Pushes before this seq, to page back',
				}),
				limit: Schema.optional(Schema.FiniteFromString),
			},
			success: Schema.Array(PushInfo),
			error: NotFound,
		}).annotateMerge(doc('browsers.pushes', "A browser's pushes", 'Newest first.')),
	)

export const PushesGroup = HttpApiGroup.make('pushes')
	.add(
		HttpApiEndpoint.get('pushes.read', '/api/pushes/:id', {
			params: { id: Schema.String },
			success: Pushed,
			error: NotFound,
		}).annotateMerge(doc('pushes.read', 'A push and its whole index')),
	)
	.add(
		HttpApiEndpoint.post('pushes.commit', '/api/pushes', {
			payload: PushInput,
			success: PushInfo.pipe(HttpApiSchema.status(201)),
			error: [InvalidInput, StalePush, MissingEntries],
		}).annotateMerge(
			doc(
				'pushes.commit',
				'Push',
				"Makes this the browser's latest push. Refused if `parent` isn't its latest (StalePush), or saved tabs it names aren't uploaded (MissingEntries).",
			),
		),
	)

/**
 * A browser's library, live: TinyBase's WebSocket sync of its index, each browser's at a path
 * of its own on the server, kept in SQLite. Pushes are unchanged; this is the live view.
 */
export const LiveGroup = HttpApiGroup.make('live').add(
	HttpApiEndpoint.post('live.ticket', '/api/live/ticket', {
		payload: Schema.Struct({ browser: Schema.String }),
		success: LiveTicket,
		error: NotFound,
	}).annotateMerge(
		doc(
			'live.ticket',
			"Open a browser's live library",
			"Returns where to open a WebSocket for it (TinyBase's sync protocol), once, within a minute. The browser itself may write its own; your other browsers and the dashboard only follow.",
		),
	),
)

/** Saved tabs (a session's or a checkpoint's), stored once per account by id */
export const EntriesGroup = HttpApiGroup.make('entries')
	.add(
		HttpApiEndpoint.post('entries.missing', '/api/entries/missing', {
			payload: Ids,
			success: Schema.Struct({ missing: Schema.Array(Schema.String) }),
			error: InvalidInput,
		}).annotateMerge(doc('entries.missing', "Which of these the server hasn't got")),
	)
	.add(
		HttpApiEndpoint.post('entries.upload', '/api/entries', {
			payload: Schema.Struct({ entries: Entries }),
			success: Schema.Struct({ stored: Schema.Int, kept: Schema.Int }),
			error: InvalidInput,
		}).annotateMerge(
			doc(
				'entries.upload',
				'Upload saved tabs',
				'One already stored is kept as it was: they never change. Up to 8 MB a request.',
			),
		),
	)
	.add(
		HttpApiEndpoint.post('entries.read', '/api/entries/read', {
			payload: Ids,
			success: Schema.Struct({ entries: Entries, missing: Schema.Array(Schema.String) }),
			error: InvalidInput,
		}).annotateMerge(
			doc(
				'entries.read',
				'Read saved tabs',
				'Many at once; a POST, since a list of ids is long.',
			),
		),
	)

export const Api = HttpApi.make('papaya-sync')
	.add(ServerGroup)
	.add(AuthGroup)
	.add(WebGroup)
	.add(BrowsersGroup)
	.add(PushesGroup)
	.add(EntriesGroup)
	.add(LiveGroup)
	.middleware(Authorization)
	.middleware(SchemaErrorMiddleware)
	.annotateMerge(
		OpenApi.annotations({
			title: 'papaya-sync',
			description:
				'Where each of your browsers pushes its Papaya library, and looks at the others. Each browser pushes only as itself, and every push is kept.',
			// Sign-in is checked before routing (see the server), so the contract only documents it
			transform: (spec) => ({
				...spec,
				components: {
					...spec.components,
					securitySchemes: {
						...spec.components?.securitySchemes,
						browser: {
							type: 'http',
							scheme: 'bearer',
							description: "A browser's token (`pb_…`), from auth.verify.",
						},
						dashboard: {
							type: 'apiKey',
							in: 'cookie',
							name: '__Host-papaya_session',
							description:
								"The dashboard's session, from web.verify (`papaya_session` over plain HTTP). Reads, and signing a browser out.",
						},
					},
				},
				security: [{ browser: [] }, { dashboard: [] }],
			}),
		}),
	)

export type EndpointName = {
	[G in keyof typeof Api.groups]: keyof (typeof Api.groups)[G]['endpoints']
}[keyof typeof Api.groups]

/** The endpoint a method and path reach, or why none does */
export function endpointOf(
	method: string,
	pathname: string,
): { readonly name: EndpointName } | { readonly missing: 'path' | 'method' } {
	let pathMatched = false
	for (const group of Object.values(Api.groups))
		for (const endpoint of Object.values(group.endpoints)) {
			if (!pathPattern(endpoint.path).test(pathname)) continue
			pathMatched = true
			if (endpoint.method === method) return { name: endpoint.identifier as EndpointName }
		}
	return { missing: pathMatched ? 'method' : 'path' }
}

const patterns = new Map<string, RegExp>()
const pathPattern = (path: string) => {
	let pattern = patterns.get(path)
	if (!pattern) {
		pattern = new RegExp(`^${path.replace(/:[A-Za-z]+/g, '[^/]+')}$`)
		patterns.set(path, pattern)
	}
	return pattern
}
