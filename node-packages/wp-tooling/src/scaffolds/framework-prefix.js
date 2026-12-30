'use strict';

const PACKAGE = 'rtcamp/wp-primitives';
const NAMESPACE = 'rtCamp\\WPPrimitives\\';

/**
 * Point wp-primitives references at the copy the project prefixes with Strauss.
 *
 * @param {string}      code     - Rendered template.
 * @param {Object|null} composer - Parsed composer.json, or null.
 * @return {string} The code, unchanged when the project doesn't prefix wp-primitives.
 */
function prefixFramework(code, composer) {
	const { namespace_prefix: prefix, packages } =
		composer?.extra?.strauss || {};
	if (!prefix || !packages?.includes(PACKAGE)) {
		return code;
	}
	return code.replaceAll(NAMESPACE, () => prefix + NAMESPACE);
}

module.exports = { prefixFramework };
