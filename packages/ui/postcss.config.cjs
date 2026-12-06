/**
 * How Papaya's CSS is processed, for each app to use (its own postcss.config.cjs requires
 * this one). Plugins are loaded here, so they come from this package.
 */
module.exports = {
	plugins: [
		require('postcss-nested'),
		// Pairs with the focus-visible polyfill each app imports
		require('postcss-focus-visible')({ replaceWith: '[data-focus-visible-added]' }),
		require('@tailwindcss/postcss'),
	],
}
