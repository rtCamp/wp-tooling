/**
 * Resolve the perf runner's config and the URLs it should test.
 *
 * URLs and layer settings come from the project's perf config —
 * `.perfrc.json` by default, or an explicit `--config` path — mirroring
 * `src/a11y/urls.js`. Unlike the a11y config, the perf config is OPTIONAL
 * when `--url` is supplied: a project with no `.perfrc.json` can still run
 * `wp-tooling perf --url <url>` against every layer's built-in defaults.
 * Repeatable `--url` values REPLACE the config's `urls[]` entirely; every
 * other section (webVitals, lighthouse, server, thresholds) still comes
 * from the config when one is present. A library caller can pass a config
 * object instead, and then no file is read. Read-only — never mutates the
 * config.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { RunnerError } = require('./errors');

/** Default perf config filename, relative to the project root. */
const DEFAULT_CONFIG = '.perfrc.json';

/** Built-in defaults for every config section. */
const DEFAULTS = {
	urls: [],
	webVitals: {
		settleMs: 3000,
		timeoutMs: 30000,
		chromeArgs: ['--no-sandbox'],
		runs: 1,
		cpuSlowdown: 1,
		viewport: null,
		click: '',
		details: false,
	},
	lighthouse: {
		enabled: true,
		categories: ['performance'],
		topAudits: 5,
	},
	server: {
		enabled: false,
		command: [
			'npx',
			'--no-install',
			'wp-env',
			'run',
			'cli',
			'--env-cwd=.',
			'--',
			'wp',
		],
		shim: 'server-profile.php',
		top: 15,
	},
	thresholds: {
		cwv: 'poor',
		lighthousePerformance: 0.5,
	},
};

/** Accepted `thresholds.cwv` modes (see `normalize.js` `isCwvIssue`). */
const CWV_MODES = ['poor', 'needs-improvement', 'never'];

/**
 * @param {unknown} value Value to check.
 * @return {boolean} True for 1, 2, 3 and up.
 */
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

/**
 * Describe why a section field's value is invalid, judged against the type of
 * its built-in default. Unknown keys are not checked — they are never read.
 *
 * @param {string}  key   Field name.
 * @param {unknown} value Configured value.
 * @param {unknown} def   Built-in default for the field.
 * @return {string|null} What was expected, or `null` when the value is valid.
 */
function fieldProblem(key, value, def) {
	if (Array.isArray(def)) {
		return Array.isArray(value) &&
			value.length > 0 &&
			value.every((v) => typeof v === 'string' && v.length > 0)
			? null
			: 'a non-empty array of strings';
	}
	if (key === 'runs') {
		return isPositiveInteger(value) ? null : 'a positive integer';
	}
	if (key === 'cpuSlowdown') {
		return Number.isFinite(value) && value >= 1
			? null
			: 'a number of 1 or more';
	}
	if (key === 'viewport') {
		return value === null ||
			(isPositiveInteger(value.width) && isPositiveInteger(value.height))
			? null
			: 'null, or an object with a positive integer "width" and "height"';
	}
	if (typeof def === 'number') {
		return Number.isFinite(value) && value >= 0
			? null
			: 'a non-negative number';
	}
	if (key === 'cwv') {
		return CWV_MODES.includes(value)
			? null
			: `one of ${CWV_MODES.map((m) => `"${m}"`).join(', ')}`;
	}
	return typeof value === typeof def ? null : `a ${typeof def}`;
}

/**
 * Reject a parsed config whose known fields have the wrong type, so a typo
 * like `"enabled": "false"` cannot silently invert a layer or surface later
 * as a degraded layer instead of a config error.
 *
 * @param {unknown} raw        Parsed config.
 * @param {string}  configPath Config path, or "the config option", for the error message.
 * @throws {RunnerError} `EBADCONFIG` naming the first invalid field.
 */
function validateConfig(raw, configPath) {
	const fail = (field, expected) => {
		throw new RunnerError(
			'EBADCONFIG',
			`invalid ${configPath}: "${field}" must be ${expected}`,
			{ configPath }
		);
	};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		fail('(root)', 'an object');
	}
	if (raw.urls !== undefined && !Array.isArray(raw.urls)) {
		fail('urls', 'an array of URL strings');
	}
	for (const section of Object.keys(DEFAULTS)) {
		const override = raw[section];
		if (section === 'urls' || override === undefined) {
			continue;
		}
		if (
			!override ||
			typeof override !== 'object' ||
			Array.isArray(override)
		) {
			fail(section, 'an object');
		}
		for (const [key, def] of Object.entries(DEFAULTS[section])) {
			if (override[key] === undefined) {
				continue;
			}
			const expected = fieldProblem(key, override[key], def);
			if (expected) {
				fail(`${section}.${key}`, expected);
			}
		}
	}
}

/**
 * Shallow-merge a config section over its defaults. An `undefined` value counts
 * as not set, as it does in `validateConfig`.
 *
 * @param {Object}  defaults Section defaults.
 * @param {unknown} override Raw override value from the parsed config.
 * @return {Object} Merged section.
 */
function mergeSection(defaults, override) {
	if (!override || typeof override !== 'object' || Array.isArray(override)) {
		return { ...defaults };
	}
	const set = Object.entries(override).filter(
		([, value]) => value !== undefined
	);
	return { ...defaults, ...Object.fromEntries(set) };
}

/**
 * Merge a raw parsed config over the built-in defaults, section by section.
 *
 * @param {unknown} raw Parsed config (or `null`/`undefined` when there is none).
 * @return {Object} Fully merged config.
 */
function mergeConfig(raw) {
	const cfg = raw && typeof raw === 'object' ? raw : {};
	const urls = Array.isArray(cfg.urls)
		? cfg.urls.filter((u) => typeof u === 'string' && u.length > 0)
		: DEFAULTS.urls;
	return {
		urls,
		webVitals: mergeSection(DEFAULTS.webVitals, cfg.webVitals),
		lighthouse: mergeSection(DEFAULTS.lighthouse, cfg.lighthouse),
		server: mergeSection(DEFAULTS.server, cfg.server),
		thresholds: mergeSection(DEFAULTS.thresholds, cfg.thresholds),
	};
}

/**
 * Read and parse the config file.
 *
 * @param {string}  configPath Absolute config path.
 * @param {boolean} optional   Whether the file may be absent (URLs were passed explicitly).
 * @return {unknown} Parsed config, or `undefined` when there is no file.
 * @throws {RunnerError} `ECONFIGREAD` / `ENOURLS` / `EBADJSON`.
 */
function readConfig(configPath, optional) {
	let text;
	try {
		text = fs.readFileSync(configPath, 'utf8');
	} catch (err) {
		if (err.code !== 'ENOENT') {
			throw new RunnerError(
				'ECONFIGREAD',
				`could not read ${configPath}: ${err.message}`,
				{ configPath }
			);
		}
		if (!optional) {
			throw new RunnerError(
				'ENOURLS',
				`no URLs to test: could not read ${configPath} (${(
					err.message || ''
				).toString()}). Add a "${DEFAULT_CONFIG}" with a "urls" array, or pass --url — \`wp-tooling add setup/perf\` can scaffold one.`,
				{ configPath }
			);
		}
		return undefined;
	}

	try {
		return JSON.parse(text);
	} catch (err) {
		throw new RunnerError(
			'EBADJSON',
			`invalid JSON in ${configPath}: ${err.message}`,
			{ configPath }
		);
	}
}

/**
 * Resolve the perf config and the URLs to test.
 *
 * @param {Object}   [options]
 * @param {Object}   [options.config]     Config object to use instead of a config file.
 * @param {string}   [options.configPath] Path to the perf config (default `.perfrc.json`).
 * @param {string[]} [options.urls]       Repeatable `--url` values; replaces the config's `urls[]` when non-empty.
 * @param {string}   [options.cwd]        Project root.
 * @return {{config: Object, configPath: string|null, urls: string[]}} Resolved config, the
 *   config path actually read (`null` when none was read), and the effective URL list.
 * @throws {RunnerError} `ENOURLS` when no URLs are available; `EBADJSON` when the config
 *   is malformed; `EBADCONFIG` when a known field has the wrong type or value;
 *   `ECONFIGREAD` when the config path exists but could not be read.
 */
function resolveConfig(options = {}) {
	const cwd = options.cwd || process.cwd();
	const explicitUrls = Array.isArray(options.urls)
		? options.urls.filter((u) => typeof u === 'string' && u.length > 0)
		: [];

	let raw = options.config;
	let source = 'the config option';
	let resolvedConfigPath = null;
	if (raw === undefined) {
		source = options.configPath
			? path.resolve(cwd, options.configPath)
			: path.join(cwd, DEFAULT_CONFIG);
		raw = readConfig(source, explicitUrls.length > 0);
		resolvedConfigPath = raw === undefined ? null : source;
	}
	if (raw !== undefined) {
		validateConfig(raw, source);
	}

	const config = mergeConfig(raw);
	const urls = explicitUrls.length > 0 ? explicitUrls : config.urls;
	config.urls = urls;

	if (urls.length === 0) {
		throw new RunnerError(
			'ENOURLS',
			`no "urls" entries found in ${source}. Add the URLs to test there, or pass --url.`,
			{ configPath: resolvedConfigPath }
		);
	}

	return { config, configPath: resolvedConfigPath, urls };
}

module.exports = { resolveConfig, mergeConfig, DEFAULT_CONFIG, DEFAULTS };
