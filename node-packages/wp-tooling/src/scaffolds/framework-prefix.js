'use strict';

/**
 * Point generated code at a Strauss-prefixed copy of rtcamp/wp-primitives.
 *
 * Templates import the framework as `rtCamp\WPPrimitives\…`. A project that
 * prefixes the package with Strauss (https://github.com/BrianHenryIE/strauss)
 * only autoloads it as `<namespace_prefix>rtCamp\WPPrimitives\…`, so generated
 * code has to use that name.
 */

const PACKAGE = 'rtcamp/wp-primitives';

// `rtCamp\WPPrimitives\`, optionally fully qualified, unless it is already the
// tail of a longer (prefixed) name.
const REFERENCE_RE = /(?<![\w\\])(\\?)rtCamp\\WPPrimitives\\/g;

/**
 * The Strauss namespace prefix applied to rtcamp/wp-primitives, read from the
 * project's composer.json `extra.strauss`.
 *
 * Mirrors how Strauss picks packages: `extra.strauss.packages` when set,
 * otherwise everything in `require`, minus `exclude_from_prefix.packages`.
 * Projects that leave `namespace_prefix` for Strauss to infer are not detected.
 *
 * @param {Object|null} composer - Parsed composer.json, or null.
 * @return {string} The prefix with its trailing `\`, or '' when not prefixed.
 */
function frameworkPrefix(composer) {
	const strauss = composer?.extra?.strauss;
	if (!strauss || typeof strauss.namespace_prefix !== 'string') {
		return '';
	}

	const listed = Array.isArray(strauss.packages) ? strauss.packages : [];
	const packages = listed.length
		? listed
		: Object.keys(composer.require || {});
	const excluded = strauss.exclude_from_prefix?.packages || [];

	if (!packages.includes(PACKAGE) || excluded.includes(PACKAGE)) {
		return '';
	}

	const prefix = strauss.namespace_prefix.replace(/^\\+|\\+$/g, '');
	return prefix ? `${prefix}\\` : '';
}

/**
 * Rewrite `rtCamp\WPPrimitives\` references in rendered code to the prefixed name.
 *
 * @param {string} source - Rendered code.
 * @param {string} prefix - Value from {@link frameworkPrefix}.
 * @return {string} The code with prefixed references, or unchanged when prefix is ''.
 */
function prefixFramework(source, prefix) {
	if (!prefix || typeof source !== 'string') {
		return source;
	}
	return source.replace(
		REFERENCE_RE,
		(match, leading) => `${leading}${prefix}rtCamp\\WPPrimitives\\`
	);
}

module.exports = { frameworkPrefix, prefixFramework };
