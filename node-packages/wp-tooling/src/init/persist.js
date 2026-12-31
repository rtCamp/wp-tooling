/**
 * Persist the resolved project identity to a JSON file.
 *
 * Downstream tooling (e.g. a component-download script) reads this to rewrite
 * namespace / text-domain / prefixes inside fetched components.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { resolveWithin } = require('./transform');

/** Name of the persisted identity file at the project root. */
const IDENTITY_FILE = '.wp-scaffold.json';

/**
 * Thrown when `.wp-scaffold.json` exists but cannot be parsed. A corrupt
 * identity file must never be silently treated as absent: that would drop an
 * initialized project back into setup mode (and re-run destructive scaffold
 * steps). Callers branch on `code === 'EIDENTITYCORRUPT'`.
 */
class IdentityFileError extends Error {
	constructor(message, details = {}) {
		super(message);
		this.name = 'IdentityFileError';
		this.code = 'EIDENTITYCORRUPT';
		Object.assign(this, details);
	}
}

/**
 * Write the identity payload to `<root>/.wp-scaffold.json` (tab-indented).
 *
 * @param {string}                                                 root        - Project root.
 * @param {Object}                                                 payload     - Identity payload to persist.
 * @param {Object}                                                 [ui]        - `@rtcamp/wp-tooling/ui` for an optional log line.
 * @param {(file: string, data: string, encoding: string) => void} [writeFile] Synchronous writer (journaled during identity edits).
 * @return {string} Absolute path written.
 */
const writeIdentityFile = (root, payload, ui, writeFile = fs.writeFileSync) => {
	const filePath = resolveWithin(root, IDENTITY_FILE);
	writeFile(filePath, `${JSON.stringify(payload, null, '\t')}\n`, 'utf8');
	if (ui) {
		ui.info(`wrote ${IDENTITY_FILE}`);
	}
	return filePath;
};

/**
 * Read the persisted identity. Absent file -> null; unparseable file -> throw.
 *
 * @param {string} root - Project root.
 * @return {Object|null} The parsed identity, or null when the file is absent.
 * @throws {IdentityFileError} EIDENTITYCORRUPT when the file exists but cannot
 *                             be parsed (callers decide whether --reinit may
 *                             discard it).
 */
const readIdentityFile = (root) => {
	const filePath = resolveWithin(root, IDENTITY_FILE);
	if (!fs.existsSync(filePath)) {
		return null;
	}
	const raw = fs.readFileSync(filePath, 'utf8');
	try {
		const identity = JSON.parse(raw);
		if (
			!identity ||
			'object' !== typeof identity ||
			Array.isArray(identity)
		) {
			throw new Error('identity root must be a JSON object');
		}
		return identity;
	} catch (err) {
		throw new IdentityFileError(
			`${IDENTITY_FILE} exists but does not contain a valid identity object (${err.message}). ` +
				'Restore a valid identity file or use a fresh starter.',
			{ path: filePath }
		);
	}
};

/**
 * Prefers package.json because `release:bump` and `npm version` don't update `.wp-scaffold.json`.
 *
 * @param {string} root     - Project root.
 * @param {Object} identity - Persisted identity.
 * @return {string} Current project version.
 */
const currentVersion = (root, identity) => {
	const pkgPath = path.join(root, 'package.json');
	if (!fs.existsSync(pkgPath)) {
		return identity.version;
	}
	return (
		JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version ?? identity.version
	);
};

/**
 * Read the persisted features map ({ key: bool }), or {} when absent.
 *
 * @param {string} root - Project root.
 * @return {Object} Features map.
 */
const readFeatures = (root) => {
	const identity = readIdentityFile(root);
	return (identity && identity.features) || {};
};

/**
 * Update only the `features` field of the persisted identity, preserving every
 * other field and the file's tab indentation.
 *
 * @param {string}                                                 root        - Project root.
 * @param {Object}                                                 featuresMap - Features map to persist.
 * @param {Object}                                                 [ui]        - UI for an optional log line.
 * @param {(file: string, data: string, encoding: string) => void} [writeFile] Journaled synchronous writer.
 * @return {string} Absolute path written.
 */
const writeFeatures = (root, featuresMap, ui, writeFile = fs.writeFileSync) => {
	const identity = readIdentityFile(root) || {};
	identity.features = featuresMap;
	return writeIdentityFile(root, identity, ui, writeFile);
};

module.exports = {
	writeIdentityFile,
	readIdentityFile,
	currentVersion,
	readFeatures,
	writeFeatures,
	IdentityFileError,
	IDENTITY_FILE,
};
