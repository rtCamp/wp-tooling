/**
 * Feature kernel -- generic, feature-agnostic toggle mechanics.
 *
 * A feature is declared as DATA in a scaffold config (key/label + optional
 * declarative `apply` of files/deps/scripts + optional `onEnable`/`onDisable`
 * hooks + optional `detect` probe); the engine never names a specific feature.
 *
 * `.wp-scaffold.json.features` ({ key: bool }) is intent, a fresh `detect` sweep
 * is reality. Reality wins for display; the persisted map is rebuilt from a
 * detect sweep only after a successful apply.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { writeFeatures } = require('./persist');
const { resolveWithin, validateRelativePath } = require('./transform');
const { firstMissingAncestor } = require('./journal');

/**
 * Whether a manifest value is a plain object rather than an array or scalar.
 *
 * @param {unknown} value Manifest value.
 * @return {boolean} Whether the value is an object record.
 */
const isRecord = (value) =>
	Boolean(value) &&
	(Object.getPrototypeOf(value) === Object.prototype ||
		Object.getPrototypeOf(value) === null);

/**
 * Validate a config's feature manifest. Throws on first problem so the caller
 * aborts before touching disk.
 *
 * @param {Object} config - Per-project scaffold config.
 * @return {void}
 */
const validateFeatures = (config) => {
	const features = config.features || [];
	if (!Array.isArray(features)) {
		throw new Error('Expected features to be an array.');
	}
	const keys = new Set();
	const labels = new Set();

	features.forEach((feature) => {
		if (!isRecord(feature)) {
			throw new Error('Expected each feature to be an object.');
		}
		if (
			'string' !== typeof feature.key ||
			!/^[a-z][a-z0-9-]*$/.test(feature.key)
		) {
			throw new Error(
				`Feature key must match /^[a-z][a-z0-9-]*$/, got ${JSON.stringify(feature.key)}`
			);
		}
		if (keys.has(feature.key)) {
			throw new Error(`Duplicate feature key: ${feature.key}`);
		}
		keys.add(feature.key);

		if ('string' !== typeof feature.label || !feature.label.trim()) {
			throw new Error(`Feature ${feature.key} is missing a label`);
		}
		if (labels.has(feature.label)) {
			throw new Error(`Duplicate feature label: ${feature.label}`);
		}
		labels.add(feature.label);

		if (undefined !== feature.apply && !isRecord(feature.apply)) {
			throw new Error(
				`Feature ${feature.key}: expected apply to be an object.`
			);
		}
		const apply = feature.apply || {};
		if (undefined !== apply.files && !Array.isArray(apply.files)) {
			throw new Error(
				`Feature ${feature.key}: expected apply.files to be an array.`
			);
		}
		for (const file of apply.files || []) {
			validateRelativePath(file?.from);
			validateRelativePath(file?.to);
		}
		for (const field of ['dependencies', 'devDependencies', 'scripts']) {
			if (undefined !== apply[field] && !isRecord(apply[field])) {
				throw new Error(
					`Feature ${feature.key}: expected apply.${field} to be an object.`
				);
			}
			for (const [name, value] of Object.entries(apply[field] || {})) {
				if ('string' !== typeof value) {
					throw new Error(
						`Feature ${feature.key}: expected apply.${field}.${name} to be a string, received ${JSON.stringify(value)}.`
					);
				}
			}
		}

		for (const hook of ['onEnable', 'onDisable', 'detect']) {
			if (
				undefined !== feature[hook] &&
				'function' !== typeof feature[hook]
			) {
				throw new Error(
					`Feature ${feature.key}: expected ${hook} to be a function, received ${typeof feature[hook]}`
				);
			}
		}
		if (Boolean(feature.onEnable) !== Boolean(feature.onDisable)) {
			throw new Error(
				`Feature ${feature.key}: onEnable and onDisable must both be present or both absent`
			);
		}
	});
	const validateMarker = (marker, label) => {
		if (
			undefined !== marker &&
			('string' !== typeof marker || !marker.trim())
		) {
			throw new Error(
				`Expected ${label} to be a nonempty string, received ${JSON.stringify(marker)}`
			);
		}
	};
	validateMarker(config.examples?.marker, 'examples.marker');
	const groups = config.examples?.groups || [];
	if (!Array.isArray(groups)) {
		throw new Error('Expected examples.groups to be an array.');
	}
	const groupKeys = new Set();
	for (const group of groups) {
		validateMarker(group?.marker, `example ${group?.key} marker`);
		if (
			!group ||
			'string' !== typeof group.key ||
			!group.key.trim() ||
			groupKeys.has(group.key)
		) {
			throw new Error(
				`Expected a unique example key, received ${JSON.stringify(group?.key)}`
			);
		}
		if (
			'string' !== typeof group.label ||
			!group.label.trim() ||
			labels.has(group.label)
		) {
			throw new Error(
				`Expected a unique capability label, received ${JSON.stringify(group.label)}`
			);
		}
		groupKeys.add(group.key);
		labels.add(group.label);
		for (const field of ['strip', 'remove']) {
			if (undefined !== group[field] && !Array.isArray(group[field])) {
				throw new Error(
					`Example ${group.key}: expected ${field} to be an array.`
				);
			}
		}
	}
};

/**
 * Detect the indentation used by a JSON file so rewrites preserve its style.
 *
 * @param {string} raw - Raw file text.
 * @return {string} The indent unit (tab or spaces).
 */
const detectIndent = (raw) => {
	const match = raw.match(/\n([ \t]+)\S/);
	return match ? match[1] : '\t';
};

/**
 * Escape a literal for use inside a RegExp, so a dotenv key or define name
 * such as `APP.DEBUG` matches only itself.
 *
 * @param {string} value - Literal text.
 * @return {string} Pattern source matching exactly `value`.
 */
const escapeRegExp = (value) =>
	String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Build the FeatureApi handed to every hook / probe. All mutating calls record
 * an undo entry in `api._journal` so a feature can be rolled back on failure.
 *
 * @param {string} root     - Project root (absolute).
 * @param {Object} identity - Parsed .wp-scaffold.json.
 * @param {Object} ui       - Merged wp-tooling + local style UI.
 * @return {Object} The FeatureApi.
 */
const makeFeatureApi = (root, identity, ui) => {
	const journal = [];
	const notes = [];
	// Confine every api path to the project root so a feature hook can't read or
	// write outside the project being initialized.
	const join = (rel) => resolveWithin(root, rel);

	const api = {
		root,
		identity,
		ui,
		_journal: journal,
		_notes: notes,
		path: join,
		exists: (rel) => fs.existsSync(join(rel)),
		read: (rel) =>
			fs.existsSync(join(rel))
				? fs.readFileSync(join(rel), 'utf8')
				: null,

		write(rel, body) {
			const abs = join(rel);
			const existed = fs.existsSync(abs);
			const old = existed ? fs.readFileSync(abs) : null;
			const createdDir = firstMissingAncestor(path.dirname(abs));
			journal.push({
				undo: () => {
					if (existed) {
						fs.writeFileSync(abs, old);
					} else {
						fs.rmSync(abs, { force: true });
					}
					if (createdDir) {
						fs.rmSync(createdDir, { recursive: true, force: true });
					}
				},
			});
			fs.mkdirSync(path.dirname(abs), { recursive: true });
			fs.writeFileSync(abs, body);
		},

		remove(rel) {
			const abs = join(rel);
			if (!fs.existsSync(abs)) {
				return;
			}
			// Refuse directories: a buffer snapshot can't restore a tree on rollback.
			if (fs.statSync(abs).isDirectory()) {
				throw new Error(
					`remove(): refusing to delete directory "${rel}"; remove files individually so rollback can restore them.`
				);
			}
			const old = fs.readFileSync(abs);
			journal.push({
				undo: () => {
					fs.mkdirSync(path.dirname(abs), { recursive: true });
					fs.writeFileSync(abs, old);
				},
			});
			fs.rmSync(abs, { force: true });
		},

		// Read-modify-write a JSON file, preserving its indentation. `create`
		// starts from `{}` when absent, taking its indent from `indentFrom`.
		editJson(rel, mutator, opts = {}) {
			const abs = join(rel);
			const existed = fs.existsSync(abs);
			if (!existed && !opts.create) {
				throw new Error(`editJson: ${rel} not found`);
			}
			const raw = existed ? fs.readFileSync(abs, 'utf8') : null;
			const reference =
				null !== raw
					? raw
					: (opts.indentFrom && api.read(opts.indentFrom)) || '';
			const indent = detectIndent(reference);
			let obj = {};
			if (null !== raw) {
				try {
					obj = JSON.parse(raw);
				} catch (err) {
					// Name the file: a bare parse error says only "position 2".
					throw new Error(
						`editJson: ${rel} is not valid JSON -- ${err.message}`
					);
				}
			}
			mutator(obj);
			const createdDir = firstMissingAncestor(path.dirname(abs));
			journal.push({
				undo: () => {
					if (existed) {
						fs.writeFileSync(abs, raw, 'utf8');
					} else {
						fs.rmSync(abs, { force: true });
					}
					if (createdDir) {
						fs.rmSync(createdDir, { recursive: true, force: true });
					}
				},
			});
			fs.mkdirSync(path.dirname(abs), { recursive: true });
			fs.writeFileSync(
				abs,
				`${JSON.stringify(obj, null, indent)}\n`,
				'utf8'
			);
		},

		editPackageJson(mutator) {
			api.editJson('package.json', mutator);
		},

		// Defer a "do this next" line. Hooks run inside an active spinner, so
		// toggleFeatures flushes these once every transition has finished.
		note(message) {
			notes.push(message);
		},

		hasDep(name) {
			const abs = join('package.json');
			if (!fs.existsSync(abs)) {
				return false;
			}
			const pkg = JSON.parse(fs.readFileSync(abs, 'utf8'));
			return Boolean(
				(pkg.dependencies && pkg.dependencies[name]) ||
				(pkg.devDependencies && pkg.devDependencies[name])
			);
		},

		writeFlag(key, on) {
			const abs = join('.wp-features.json');
			const oldRaw = fs.existsSync(abs)
				? fs.readFileSync(abs, 'utf8')
				: null;
			const flags = null !== oldRaw ? JSON.parse(oldRaw) : {};
			flags[key] = on;
			journal.push({
				undo: () => {
					if (null !== oldRaw) {
						fs.writeFileSync(abs, oldRaw);
					} else {
						fs.rmSync(abs, { force: true });
					}
				},
			});
			fs.writeFileSync(abs, `${JSON.stringify(flags, null, '\t')}\n`);
		},

		// Read a single KEY=value from a dotenv-style file. Returns the trimmed,
		// unquoted value, or null when the file or key is absent.
		readEnv(rel, key) {
			const abs = join(rel);
			if (!fs.existsSync(abs)) {
				return null;
			}
			const raw = fs.readFileSync(abs, 'utf8');
			const match = raw.match(
				new RegExp(
					`^[ \\t]*${escapeRegExp(key)}[ \\t]*=[ \\t]*(.*)$`,
					'm'
				)
			);
			return match ? match[1].trim().replace(/^["']|["']$/g, '') : null;
		},

		// Set KEY=value in a dotenv-style file: replace the line if present,
		// append it otherwise, creating the file when missing. Journaled.
		setEnv(rel, key, value) {
			const raw = api.read(rel) || '';
			const line = `${key}=${value}`;
			const re = new RegExp(
				`^[ \\t]*${escapeRegExp(key)}[ \\t]*=.*$`,
				'm'
			);
			let next;
			if (re.test(raw)) {
				next = raw.replace(re, line);
			} else if ('' === raw) {
				next = `${line}\n`;
			} else {
				next = raw.endsWith('\n')
					? `${raw}${line}\n`
					: `${raw}\n${line}\n`;
			}
			api.write(rel, next);
		},

		// Read a `define( 'NAME', true|false )` boolean from a PHP file. Returns
		// the bool, or null when the file or define is absent. The `^[ \t]*`
		// anchor (with the `m` flag) only matches a define that starts a line, so
		// a commented-out `// define( ... )` is ignored.
		readDefine(rel, name) {
			const abs = join(rel);
			if (!fs.existsSync(abs)) {
				return null;
			}
			const raw = fs.readFileSync(abs, 'utf8');
			const match = raw.match(
				new RegExp(
					`^[ \\t]*define\\(\\s*['"]${escapeRegExp(name)}['"]\\s*,\\s*(true|false)\\s*\\)`,
					'im'
				)
			);
			return match ? 'true' === match[1].toLowerCase() : null;
		},

		// Flip an existing `define( 'NAME', true|false )` to the given boolean in
		// a PHP file. Throws when the define is absent (the entry file ships it).
		// Anchored to line start so commented-out defines are left untouched.
		// Journaled.
		setDefine(rel, name, value) {
			const raw = api.read(rel);
			if (null === raw) {
				throw new Error(`setDefine: ${rel} not found`);
			}
			const re = new RegExp(
				`(^[ \\t]*define\\(\\s*['"]${escapeRegExp(name)}['"]\\s*,\\s*)(?:true|false)(\\s*\\))`,
				'im'
			);
			if (!re.test(raw)) {
				throw new Error(
					`setDefine: define( '${name}', ... ) not found in ${rel}`
				);
			}
			api.write(rel, raw.replace(re, `$1${value ? 'true' : 'false'}$2`));
		},
	};

	return api;
};

/**
 * Attach undo failures to an error, keeping any it already carries, so a later
 * exception never hides an earlier failed rollback.
 *
 * @param {Error}   err    - Error being thrown.
 * @param {Error[]} errors - Undo failures to carry with it.
 * @return {Error} The same error, with `rollbackErrors` when there are any.
 */
const withRollbackErrors = (err, errors) => {
	if (errors.length && err && 'object' === typeof err) {
		err.rollbackErrors = [...(err.rollbackErrors || []), ...errors];
	}
	return err;
};

/**
 * Run `fn` inside the api journal; on throw, replay undo entries in reverse to
 * restore exactly what `fn` mutated, then rethrow. Nested successes retain their
 * undo entries until the outer transaction commits. Undo failures travel on the
 * thrown error as `rollbackErrors`, together with any the error already had.
 *
 * @template T
 * @param {Object}             api - FeatureApi.
 * @param {() => T|Promise<T>} fn  - Synchronous or asynchronous mutation function.
 * @return {Promise<T>} Callback result, or rejection after rollback.
 */
const runJournaled = async (api, fn) => {
	const start = api._journal.length;
	const notesStart = (api._notes || []).length;
	const depth = api._transactionDepth || 0;
	api._transactionDepth = depth + 1;
	try {
		const result = await fn();
		if (!depth) {
			api._journal.length = start;
		}
		return result;
	} catch (err) {
		const rollbackErrors = [];
		for (let i = api._journal.length - 1; i >= start; i--) {
			try {
				await api._journal[i].undo();
			} catch (rollbackError) {
				rollbackErrors.push(rollbackError);
			}
		}
		api._journal.length = start;
		// Its writes were just undone, so its notes would point at nothing.
		if (api._notes) {
			api._notes.length = notesStart;
		}
		if (rollbackErrors.length) {
			const aggregate = new AggregateError(
				[err, ...rollbackErrors],
				`${err.message}; rollback failed: ${rollbackErrors.map((error) => error.message).join('; ')}`
			);
			aggregate.rollbackErrors = [
				...(err.rollbackErrors || []),
				...rollbackErrors,
			];
			throw aggregate;
		}
		throw err;
	} finally {
		api._transactionDepth = depth;
	}
};

/**
 * Keep a FeatureApi's undo entries after its transactions succeed, so a larger
 * transaction (first setup) can undo the features it enabled. Every entry the
 * api records is synchronous.
 *
 * @param {Object} api - FeatureApi.
 * @return {() => void} Undo that replays the kept entries newest first, and throws
 *                      an AggregateError of every entry that failed.
 */
const retainJournal = (api) => {
	api._transactionDepth = (api._transactionDepth || 0) + 1;
	return () => {
		const errors = [];
		for (let i = api._journal.length - 1; i >= 0; i--) {
			try {
				api._journal[i].undo();
			} catch (error) {
				errors.push(error);
			}
		}
		api._journal.length = 0;
		if (errors.length) {
			throw new AggregateError(
				errors,
				`feature rollback failed: ${errors.map((error) => error.message).join('; ')}`
			);
		}
	};
};

/**
 * Set-if-absent merge of a feature's declarative deps/scripts into package.json.
 *
 * @param {Object} pkg   - Parsed package.json (mutated).
 * @param {Object} apply - feature.apply.
 * @param {Object} ui    - UI for conflict warnings.
 * @return {void}
 */
const mergePackage = (pkg, apply, ui) => {
	const section = (name) => {
		pkg[name] = pkg[name] || {};
		return pkg[name];
	};
	const addDeps = (target, src) => {
		Object.entries(src || {}).forEach(([name, version]) => {
			if (undefined === target[name]) {
				target[name] = version;
			}
		});
	};

	if (apply.dependencies) {
		addDeps(section('dependencies'), apply.dependencies);
	}
	if (apply.devDependencies) {
		addDeps(section('devDependencies'), apply.devDependencies);
	}
	if (apply.scripts) {
		const scripts = section('scripts');
		Object.entries(apply.scripts).forEach(([name, cmd]) => {
			if (undefined === scripts[name]) {
				scripts[name] = cmd;
			} else if (scripts[name] !== cmd && ui) {
				ui.warn(
					`Script "${name}" already exists; keeping the current value.`
				);
			}
		});
	}
};

/**
 * Remove a feature's declarative deps/scripts keys from package.json, keeping any
 * key still owned by another feature that remains enabled (no shared-dep removal).
 *
 * @param {Object} pkg       - Parsed package.json (mutated).
 * @param {Object} apply     - feature.apply.
 * @param {Array}  survivors - Features that stay enabled after this transition.
 * @return {void}
 */
const unmergePackage = (pkg, apply, survivors = []) => {
	const ownedDeps = new Set();
	const ownedScripts = new Set();
	survivors.forEach((feature) => {
		const a = feature.apply || {};
		Object.keys(a.dependencies || {}).forEach((name) =>
			ownedDeps.add(name)
		);
		Object.keys(a.devDependencies || {}).forEach((name) =>
			ownedDeps.add(name)
		);
		Object.keys(a.scripts || {}).forEach((name) => ownedScripts.add(name));
	});

	const del = (target, src, owned) => {
		if (!target) {
			return;
		}
		Object.keys(src || {}).forEach((name) => {
			if (!owned.has(name)) {
				delete target[name];
			}
		});
	};
	del(pkg.dependencies, apply.dependencies, ownedDeps);
	del(pkg.devDependencies, apply.devDependencies, ownedDeps);
	del(pkg.scripts, apply.scripts, ownedScripts);
};

/**
 * Whether a feature looks installed on disk. Detect probes must be synchronous.
 *
 * @param {Object} feature - Feature definition.
 * @param {Object} api     - FeatureApi.
 * @return {boolean} True if detected.
 */
const detectFeature = (feature, api) => {
	if (feature.detect) {
		const detected = feature.detect(api);
		if (detected && 'function' === typeof detected.then) {
			// Observe rejections so an invalid async probe cannot become unhandled.
			Promise.resolve(detected).catch(() => {});
			throw new Error(
				`Feature ${feature.key}: detect must return a synchronous value, received a Promise.`
			);
		}
		return Boolean(detected);
	}
	const apply = feature.apply || {};
	const files = apply.files || [];
	const deps = [
		...Object.keys(apply.dependencies || {}),
		...Object.keys(apply.devDependencies || {}),
	];
	if (0 === files.length && 0 === deps.length) {
		return false;
	}
	return (
		files.every((file) => api.exists(file.to)) &&
		deps.every((dep) => api.hasDep(dep))
	);
};

/**
 * Enable a feature: declarative files + deps + scripts, then onEnable.
 * Journaled, so a throw mid-way rolls back this feature only.
 *
 * @param {Object} feature     - Feature definition.
 * @param {Object} api         - FeatureApi.
 * @param {string} featuresDir - Project-relative dir holding feature assets.
 * @return {Promise<void>} Resolves after the feature is enabled.
 */
const enableFeature = async (feature, api, featuresDir) => {
	await runJournaled(api, async () => {
		const apply = feature.apply || {};

		(apply.files || []).forEach((file) => {
			const srcAbs = resolveWithin(
				path.join(api.root, featuresDir),
				file.from
			);
			const body = fs.readFileSync(srcAbs);
			const dstAbs = api.path(file.to);
			// Skip if identical, preserving any user edits to a feature-owned file.
			if (fs.existsSync(dstAbs) && fs.readFileSync(dstAbs).equals(body)) {
				return;
			}
			api.write(file.to, body);
		});

		if (apply.dependencies || apply.devDependencies || apply.scripts) {
			api.editPackageJson((pkg) => mergePackage(pkg, apply, api.ui));
		}

		if (feature.onEnable) {
			await feature.onEnable(api);
		}
	});
};

/**
 * Disable a feature: onDisable, then revert declarative files + deps + scripts.
 * Journaled.
 *
 * @param {Object} feature   - Feature definition.
 * @param {Object} api       - FeatureApi.
 * @param {Array}  survivors - Features that remain enabled (shared keys are kept).
 * @return {Promise<void>} Resolves after the feature is disabled.
 */
const disableFeature = async (feature, api, survivors = []) => {
	await runJournaled(api, async () => {
		if (feature.onDisable) {
			await feature.onDisable(api);
		}
		const apply = feature.apply || {};
		(apply.files || []).forEach((file) => api.remove(file.to));
		if (apply.dependencies || apply.devDependencies || apply.scripts) {
			api.editPackageJson((pkg) => unmergePackage(pkg, apply, survivors));
		}
	});
};

/**
 * Keys present in a persisted features map that `config.features` no longer
 * declares (e.g. a feature retired from the starter after it shipped).
 * Shared by `reconcile()` (manage-mode toggling) and `listFlow` (`--list`) --
 * the only piece of their bookkeeping that is genuinely identical rather
 * than mode-specific.
 *
 * @param {Object} config    - Per-project scaffold config.
 * @param {Object} persisted - Persisted features map ({ key: bool }).
 * @return {string[]} Retired keys.
 */
const retiredKeys = (config, persisted) => {
	const known = new Set(
		(config.features || []).map((feature) => feature.key)
	);
	return Object.keys(persisted || {}).filter((key) => !known.has(key));
};

/**
 * Reconcile persisted intent against detected reality.
 *
 * @param {Object} config    - Per-project scaffold config.
 * @param {Object} persisted - Persisted features map ({ key: bool }).
 * @param {Object} api       - FeatureApi.
 * @return {{rows: Array, unknown: string[]}} Rows + retired keys.
 */
const reconcile = (config, persisted, api) => {
	const features = config.features || [];
	const map = persisted || {};

	const rows = features.map((feature) => {
		const detected = detectFeature(feature, api);
		const intent = Boolean(map[feature.key]);
		return {
			key: feature.key,
			label: feature.label,
			description: feature.description || '',
			on: detected,
			intent,
			drift: detected !== intent,
			feature,
		};
	});

	return { rows, unknown: retiredKeys(config, map) };
};

/**
 * Compute which features must be enabled / disabled to reach `wantOn`.
 *
 * @param {Array}       rows   - Reconciled rows.
 * @param {Set<string>} wantOn - Desired ENABLED key set.
 * @return {{toEnable: Array, toDisable: Array}} Transition lists.
 */
const computeDiff = (rows, wantOn) => ({
	toEnable: rows.filter((row) => !row.on && wantOn.has(row.key)),
	toDisable: rows.filter((row) => row.on && !wantOn.has(row.key)),
});

/**
 * Fresh detected map across every declared feature ({ key: bool }).
 *
 * @param {Object} config - Per-project scaffold config.
 * @param {Object} api    - FeatureApi.
 * @return {Object} Detected features map.
 */
const detectMap = (config, api) => {
	const map = {};
	(config.features || []).forEach((feature) => {
		map[feature.key] = detectFeature(feature, api);
	});
	return map;
};

/**
 * Guarded variant of `detectMap` for read-only reporting (`--list`): a
 * throwing config-supplied `detect` probe must degrade to "unknown" instead of
 * crashing the machine contract. Toggle flows keep the loud `detectMap`.
 *
 * @param {Object} config - Per-project scaffold config.
 * @param {Object} api    - FeatureApi.
 * @return {{map: Object, errors: Array<{key: string, message: string}>}}
 *         `map[key]` is boolean, or null when that feature's probe threw.
 */
const safeDetectMap = (config, api) => {
	const map = {};
	const errors = [];
	(config.features || []).forEach((feature) => {
		try {
			map[feature.key] = detectFeature(feature, api);
		} catch (err) {
			map[feature.key] = null;
			errors.push({
				key: feature.key,
				message: err && err.message ? err.message : String(err),
			});
		}
	});
	return { map, errors };
};

/**
 * Whether a feature changes installed packages (so we know to suggest npm
 * install). Scripts alone don't qualify -- they need no install.
 *
 * @param {Object} feature - Feature definition.
 * @return {boolean} True if it has deps.
 */
const touchesPackage = (feature) => {
	const apply = feature.apply || {};
	return Boolean(apply.dependencies || apply.devDependencies);
};

/**
 * Drive one enable/disable transition to reach the desired enabled set, then
 * (manage mode) persist the post-apply detected map. Shared by the scaffold
 * flow's initial feature pick and manage-mode toggling.
 *
 * @param {Object} config - Per-project scaffold config.
 * @param {string} root   - Project root.
 * @param {Object} opts   - { mode, wantOn?, flags, api, ui, rows?, unknown? }.
 * @return {Promise<{changed: boolean, failed: string[], finalMap: Object, rollbackErrors: Error[]}>} Whether anything changed, the keys that failed, the post-apply detected map, and the undo failures of failed features.
 */
const toggleFeatures = async (config, root, opts) => {
	const { mode, api, ui } = opts;
	const flags = opts.flags || {};
	let { wantOn, rows, unknown } = opts;

	if (!rows) {
		const r = reconcile(
			config,
			(api.identity && api.identity.features) || {},
			api
		);
		rows = r.rows;
		unknown = r.unknown;
	}

	// Persist only when at least one transition succeeded. Failed, cancelled,
	// and no-op requests must not rewrite identity just to reconcile drift.
	const finalize = (changed, failed, rollbackErrors = []) => {
		const finalMap = detectMap(config, api);
		if ('manage' === mode && changed) {
			writeFeatures(root, finalMap, ui, (file, body) =>
				api.write(path.relative(root, file), body)
			);
		}
		if (failed && failed.length) {
			process.exitCode = 1;
			ui.warn(
				`Some features failed: ${failed.join(', ')}. Re-run init to retry.`
			);
		}
		return { changed, failed: failed || [], finalMap, rollbackErrors };
	};

	// Surface drift + retired features.
	rows.filter((r) => r.drift).forEach((r) =>
		ui.warn(
			`${r.key}: recorded ${r.intent ? 'enabled' : 'disabled'} but disk says ${r.on ? 'enabled' : 'disabled'}; using disk state.`
		)
	);
	(unknown || []).forEach((key) =>
		ui.warn(`${key}: retired feature still recorded; leaving untouched.`)
	);

	// Interactive: flip features from their current state via a radio menu (the
	// kit's checkbox can't pre-select), then pick Apply. Picking Apply confirms,
	// so the extra confirm below is skipped.
	let confirmedInteractively = false;
	if (!wantOn) {
		if (!rows.length) {
			ui.info('No optional features are declared.');
			return finalize(false, []);
		}

		wantOn = new Set(rows.filter((r) => r.on).map((r) => r.key));

		for (;;) {
			ui.table(
				rows.map((r) => [
					r.label,
					`${wantOn.has(r.key) ? 'enabled' : 'disabled'}${r.drift ? '  (drift)' : ''}`,
				]),
				{ title: 'Optional features' }
			);
			const choiceFor = (r) =>
				`${wantOn.has(r.key) ? '[x]' : '[ ]'} ${r.label}`;
			const byChoice = new Map(rows.map((r) => [choiceFor(r), r]));
			const choice = await ui.radio({
				message: 'Toggle a feature, or apply',
				choices: [...rows.map(choiceFor), 'Apply changes', 'Cancel'],
			});

			if ('Cancel' === choice) {
				ui.warn('No changes applied.');
				return finalize(false, []);
			}
			if ('Apply changes' === choice) {
				break;
			}
			const row = byChoice.get(choice);
			if (row) {
				if (wantOn.has(row.key)) {
					wantOn.delete(row.key);
				} else {
					wantOn.add(row.key);
				}
			}
		}
		confirmedInteractively = true;
	}

	const { toEnable, toDisable } = computeDiff(rows, wantOn);
	if (!toEnable.length && !toDisable.length) {
		ui.success('Already up to date.');
		return finalize(false, []);
	}

	ui.heading('Planned changes');
	toEnable.forEach((r) => ui.success(`+ enable  ${r.label}`));
	toDisable.forEach((r) => ui.warn(`- disable ${r.label}`));

	if (!flags.yes && !confirmedInteractively) {
		const ok = await ui.confirm({
			message: 'Apply these changes?',
			defaultValue: true,
		});
		if (!ok) {
			ui.warn('No changes applied.');
			return finalize(false, []);
		}
	}

	return runJournaled(api, async () => {
		const featuresDir = config.featuresDir || 'bin/features';
		const enabledKeys = new Set(
			rows.filter((row) => row.on).map((row) => row.key)
		);
		const failed = [];
		// A failed feature whose own undo also failed; reported to the caller.
		const rollbackErrors = [];
		let depsChanged = false;
		let changed = false;

		// Disable before enable: frees files/deps before any re-add.
		for (const r of toDisable) {
			const spin = ui.spinner(`Disabling ${r.label}...`);
			spin.start();
			try {
				const survivors = (config.features || []).filter(
					(feature) =>
						feature.key !== r.key &&
						(enabledKeys.has(feature.key) ||
							wantOn.has(feature.key))
				);
				await disableFeature(r.feature, api, survivors);
				changed = true;
				enabledKeys.delete(r.key);
				spin.succeed(`Disabled ${r.label}`);
				depsChanged = depsChanged || touchesPackage(r.feature);
			} catch (err) {
				spin.fail(`Failed to disable ${r.label}`);
				ui.error(err.message);
				failed.push(r.key);
				rollbackErrors.push(...(err.rollbackErrors || []));
			}
			if (failed.length) {
				break;
			}
		}
		for (const r of toEnable) {
			if (failed.length) {
				break;
			}
			const spin = ui.spinner(`Enabling ${r.label}...`);
			spin.start();
			try {
				await enableFeature(r.feature, api, featuresDir);
				changed = true;
				spin.succeed(`Enabled ${r.label}`);
				depsChanged = depsChanged || touchesPackage(r.feature);
			} catch (err) {
				spin.fail(`Failed to enable ${r.label}`);
				ui.error(err.message);
				failed.push(r.key);
				rollbackErrors.push(...(err.rollbackErrors || []));
			}
		}

		try {
			const result = finalize(changed, failed, rollbackErrors);
			if (depsChanged) {
				ui.warn('Dependencies changed -- run `npm install` to sync.');
			}
			// Drained, so a manage-mode loop that toggles twice doesn't reprint them.
			const notes = api._notes || [];
			if (notes.length) {
				ui.heading('Next steps');
				notes.splice(0).forEach((message) => ui.info(message));
			}
			if (!failed.length) {
				ui.success('Features updated.');
			}

			return result;
		} catch (err) {
			// Carry the earlier undo failures through to the caller.
			throw withRollbackErrors(err, rollbackErrors);
		}
	});
};

module.exports = {
	validateFeatures,
	makeFeatureApi,
	detectIndent,
	detectFeature,
	enableFeature,
	disableFeature,
	retiredKeys,
	reconcile,
	computeDiff,
	detectMap,
	safeDetectMap,
	toggleFeatures,
	retainJournal,
};
