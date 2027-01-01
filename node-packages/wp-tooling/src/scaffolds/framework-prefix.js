'use strict';

const PACKAGE = 'rtcamp/wp-primitives';

// Skips names that already carry a prefix.
const REFERENCE_RE = /(?<![\w\\])(\\?)(rtCamp\\WPPrimitives\\)/g;

/**
 * Point wp-primitives references at the copy the project prefixes with Strauss.
 *
 * @param {string}      code     - Rendered template.
 * @param {Object|null} composer - Parsed composer.json, or null.
 * @return {string} The code, unchanged when the project doesn't prefix wp-primitives.
 */
function prefixFramework(code, composer) {
	const { namespace_prefix: configured, packages } =
		composer?.extra?.strauss || {};
	const prefix = configured?.replace(/^\\+|\\+$/g, '');
	if (!prefix || !packages?.includes(PACKAGE)) {
		return code;
	}
	return code.replace(
		REFERENCE_RE,
		(match, slash, name) => `${slash}${prefix}\\${name}`
	);
}

module.exports = { prefixFramework };
