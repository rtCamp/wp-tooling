'use strict';

/**
 * Point generated code at a Strauss-prefixed copy of rtcamp/wp-primitives.
 *
 * Templates import the framework as `rtCamp\WPPrimitives\…`. A project that
 * prefixes the package with Strauss (https://github.com/BrianHenryIE/strauss)
 * only autoloads it under the new namespace, so generated code has to use that.
 */

const fs = require('fs');
const path = require('path');

const PACKAGE = 'rtcamp/wp-primitives';
const NAMESPACE = 'rtCamp\\WPPrimitives';

// `rtCamp\WPPrimitives\`, optionally fully qualified, unless it is already the
// tail of a longer (prefixed) name.
const REFERENCE_RE = /(?<![\w\\])(\\?)rtCamp\\WPPrimitives\\/g;

/**
 * The namespace this project autoloads rtcamp/wp-primitives under.
 *
 * Read from the installed copy when there is one. Before `composer install`,
 * inferred from the Strauss config the way Strauss does it.
 *
 * @param {string}      cwd      - Project root.
 * @param {Object|null} composer - Parsed composer.json, or null.
 * @return {string} The namespace without a trailing `\`; `rtCamp\WPPrimitives` when not prefixed.
 */
function frameworkNamespace(cwd, composer) {
	if (!composer || !usesStrauss(composer)) {
		return NAMESPACE;
	}

	const dir = targetDir(composer);
	const installed = installedNamespace(path.join(cwd, dir, PACKAGE));
	// An in-place copy may just not be prefixed yet; a separate copy is final.
	if (installed && (installed !== NAMESPACE || !isVendor(dir))) {
		return installed;
	}

	const config = straussConfig(composer);
	if (!prefixesPackage(composer, config)) {
		return NAMESPACE;
	}
	const prefix = inferPrefix(composer, config).replace(/^\\+|\\+$/g, '');
	return prefix ? `${prefix}\\${NAMESPACE}` : NAMESPACE;
}

/**
 * Rewrite `rtCamp\WPPrimitives\` references in rendered code.
 *
 * @param {string} source    - Rendered code.
 * @param {string} namespace - Value from {@link frameworkNamespace}.
 * @return {string} The code with the project's framework namespace.
 */
function rewriteFramework(source, namespace) {
	if (namespace === NAMESPACE || typeof source !== 'string') {
		return source;
	}
	return source.replace(
		REFERENCE_RE,
		(match, leading) => `${leading}${namespace}\\`
	);
}

// Strauss runs from a phar or a dev dependency, with or without extra config.
function usesStrauss(composer) {
	const extra = composer.extra || {};
	if (extra.strauss || extra.mozart) {
		return true;
	}
	const requires = {
		...(composer.require || {}),
		...(composer['require-dev'] || {}),
	};
	if ('brianhenryie/strauss' in requires) {
		return true;
	}
	return /\bstrauss\b/i.test(JSON.stringify(composer.scripts || {}));
}

// Strauss reads `extra.mozart` and replaces it wholesale with `extra.strauss`.
function straussConfig(composer) {
	const extra = composer.extra || {};
	const config = extra.strauss || extra.mozart;
	return config && typeof config === 'object' ? config : {};
}

// Where Strauss writes the prefixed copy: `target_directory`, default `vendor-prefixed`.
function targetDir(composer) {
	const config = straussConfig(composer);
	const dir = config.target_directory || config.dep_directory;
	return typeof dir === 'string' && dir ? dir : 'vendor-prefixed';
}

function isVendor(dir) {
	return path.normalize(dir).replace(/[\\/]+$/, '') === 'vendor';
}

// Root namespace of the package's first PSR-4 directory, or null if not installed.
function installedNamespace(dir) {
	let psr4;
	try {
		psr4 = JSON.parse(fs.readFileSync(path.join(dir, 'composer.json')))
			?.autoload?.['psr-4'];
	} catch {
		return null;
	}
	const key = psr4 && Object.keys(psr4)[0];
	if (!key) {
		return null;
	}
	const root = Array.isArray(psr4[key]) ? psr4[key][0] : psr4[key];
	return rootNamespace(path.join(dir, root));
}

// A file directly in the PSR-4 directory declares the root namespace itself.
function rootNamespace(dir) {
	let entries;
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return null;
	}
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.endsWith('.php')) {
			continue;
		}
		const source = fs.readFileSync(path.join(dir, entry.name), 'utf8');
		const match = source.match(/^namespace\s+([^;{\s]+)/m);
		if (match) {
			return match[1].replace(/^\\+|\\+$/g, '');
		}
	}
	return null;
}

// Strauss's package list: `packages`, else `require`, minus the exclusions.
function prefixesPackage(composer, config) {
	const namespaces = [
		...(config.exclude_from_prefix?.namespaces || []),
		...(config.exclude_from_copy?.namespaces || []),
	].map((ns) => String(ns).replace(/^[\\/]+|[\\/]+$/g, ''));
	if (namespaces.some((ns) => ns && NAMESPACE.startsWith(ns))) {
		return false;
	}

	const listed = Array.isArray(config.packages) ? config.packages : [];
	const packages = listed.length
		? listed
		: Object.keys(composer.require || {});
	const excluded = [
		...(config.exclude_from_prefix?.packages || []),
		...(config.exclude_from_copy?.packages || []),
		...(config.exclude_prefix_packages || []),
		...(config.exclude_packages || []),
	];
	return packages.includes(PACKAGE) && !excluded.includes(PACKAGE);
}

// Strauss's own defaults, in its order: StraussConfig::__construct().
function inferPrefix(composer, config) {
	const explicit = config.namespace_prefix ?? config.dep_namespace;
	if (typeof explicit === 'string') {
		return explicit;
	}
	for (const type of ['psr-4', 'psr-0']) {
		const map = composer.autoload?.[type];
		const key = map && Object.keys(map)[0];
		if (key) {
			return key;
		}
	}
	if (typeof composer.name === 'string' && composer.name) {
		return `${composer.name
			.replace(/[^\w/]+/g, '_')
			.replace(/\//g, '\\')}\\`.replace(
			/(^|_|\\)([a-z])/g,
			(match, before, letter) => before + letter.toUpperCase()
		);
	}
	if (typeof config.classmap_prefix === 'string') {
		return config.classmap_prefix.replace(/_+$/, '');
	}
	return '';
}

module.exports = { frameworkNamespace, rewriteFramework };
