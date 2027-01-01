/* eslint no-console: 0 */

/**
 * Init engine -- shared project setup for rtCamp WordPress starters.
 *
 * Consumed by a thin `bin/init.js` in each starter (theme / plugin), which calls
 * `run( config, { root } )` with a per-project `scaffold.config.js`. All terminal
 * I/O goes through `@rtcamp/wp-tooling/ui`.
 *
 * Flow: confirm -> name (validated) -> review identity -> select capabilities
 * -> confirm changes -> apply identity/version/capabilities -> cleanup (first
 * setup only) -> refresh composer.lock and the autoloader -> persist
 * `.wp-scaffold.json` -> lint:js:fix -> optional git + hooks -> initial commit.
 *
 * Every project-file change up to and including `.wp-scaffold.json` goes
 * through one journal. A failure before the marker is written undoes them, so
 * the next run starts a clean first setup. Formatting and Git run after that
 * point.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Every UI primitive -- Wizard, prompts, spinner, styled status lines, table --
// comes from the wp-tooling kit.
const ui = require('../ui');
const debug = require('../debug');

const {
	identityFromName,
	validateName,
	validateIdentity,
	buildIdentityReplacements,
	editIdentityFields,
} = require('./identity');
const {
	collectFiles,
	planRenames,
	replaceInFiles,
	executeRenames,
	applyVersion,
	syncPackageLock,
} = require('./transform');
const { createJournal, isTrash } = require('./journal');
const {
	writeIdentityFile,
	readIdentityFile,
	currentVersion,
	IdentityFileError,
	IDENTITY_FILE,
} = require('./persist');
const { initRepo, commitAll, installGitHooks } = require('./git');
const { runSetupCleanup } = require('./cleanup');
const {
	validateFeatures,
	makeFeatureApi,
	safeDetectMap,
	retiredKeys,
	toggleFeatures,
	retainJournal,
} = require('./features');
const {
	usageError,
	validateSetupFlags,
	validatePaths,
} = require('./validation');
const { manageFlow, showStatus } = require('./manage');
const { selectCapabilities } = require('./selection');
const { applyExamples } = require('./examples');
const { listCapabilities, showCapabilities } = require('./capabilities');
const { formatErrorPayload } = require('../scaffolds/errors');

const DEFAULT_VERSION = '1.0.0';
const GENERATED_BY = '@rtcamp/wp-tooling init';

/**
 * Capitalise the first letter of a word.
 *
 * @param {string} word - Input.
 * @return {string} Capitalised word.
 */
const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * Print CLI usage.
 *
 * @param {string} kind - "theme" / "plugin".
 * @return {void}
 */
const printHelp = (kind) => {
	console.log(`
Usage: npm run init [-- options]

Set up this ${kind}: rename the starter tokens to your project name, apply the
version and capabilities, remove the starter-only files, persist identity to
.wp-scaffold.json, then optional git / hooks. If setup fails before
.wp-scaffold.json is written, its file changes are undone; fix the problem and
run it again.

Once set up (.wp-scaffold.json exists), 'npm run init' enters MANAGE mode to
edit project details (name, namespace, prefixes, ...) and toggle optional
features. Re-runnable any time.

Scaffold options (first run):
  --name=NAME      Use NAME without prompting (required with --yes).
  --version=VER    Set the project version (default 1.0.0).
  -y, --yes        Accept defaults, no prompts; for CI. Needs --name.
  --remove-examples[=a,b]  Remove all (or just the listed) capability sets.
  --keep-examples    Keep every capability set (non-interactive).
  --features=a,b     Enable exactly these optional features (empty = none).
  --enable=a,b       Enable features (delta over defaults).
  --disable=a,b      Disable features (delta over defaults).
  --reinit         Reapply identity/features and keep the current version
                   (--version overrides it); example removal and cleanup are
                   first-setup only and do not run again.

  Interactive runs show ONE grouped "Select the capabilities to include"
  prompt (by category); unchecking a capability removes it entirely.

Manage options (after set up):
  --features=a,b   Set the exact enabled feature set (empty = none).
  --enable=a,b     Enable features (delta).
  --disable=a,b    Disable features (delta).
  -y, --yes        Apply the flag selection without confirming.

Query options (any time, before or after set up):
  --list           List capabilities and optional features, then exit.
  --json           With --list: emit one JSON line
                   ({ mode, capabilities, features, warnings }).

General:
  -h, --help       Show this help.
`);
};

/**
 * Parse CLI flags for the setup flow.
 *
 * @param {string[]} argv - Arguments (without --help).
 * @return {{ flags: Object, unknown: string[] }} Parsed flags and any unrecognised args.
 */
const parseFlags = (argv) => {
	const flags = { yes: false };
	const unknown = [];

	argv.forEach((arg) => {
		if ('--yes' === arg || '-y' === arg) {
			flags.yes = true;
		} else if (arg.startsWith('--name=')) {
			flags.name = arg.slice('--name='.length);
		} else if (arg.startsWith('--version=')) {
			flags.version = arg.slice('--version='.length);
		} else if ('--remove-examples' === arg) {
			flags.removeExamples = true;
		} else if (arg.startsWith('--remove-examples=')) {
			flags.removeExamples = arg
				.slice('--remove-examples='.length)
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		} else if ('--keep-examples' === arg) {
			flags.keepExamples = true;
		} else if (arg.startsWith('--features=')) {
			flags.features = arg
				.slice('--features='.length)
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		} else if (arg.startsWith('--enable=')) {
			flags.enable = arg
				.slice('--enable='.length)
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		} else if (arg.startsWith('--disable=')) {
			flags.disable = arg
				.slice('--disable='.length)
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
		} else {
			unknown.push(arg);
		}
	});

	return { flags, unknown };
};

/**
 * The starter's placeholder identity (replacement source for a fresh scaffold).
 *
 * @param {Object} config - Per-project scaffold config.
 * @return {Object} The full placeholder identity.
 */
const placeholderIdentity = (config) =>
	identityFromName(config.source.name, config, config.source);

/**
 * Build replacement pairs + persisted payload for a chosen target identity.
 *
 * @param {Object}      config   - Per-project scaffold config.
 * @param {Object}      targetId - The full target identity (post-edit).
 * @param {Object|null} existing - Current identity for reinitialization.
 * @return {Object} { replacements, persistPayload }
 */
const contextFromIdentity = (config, targetId, existing) => {
	const replacements = buildIdentityReplacements(
		existing || placeholderIdentity(config),
		targetId
	);

	const persistPayload = {
		...existing,
		name: targetId.name,
		kind: config.kind,
		version: targetId.version,
		slug: targetId.textDomain,
		textDomain: targetId.textDomain,
		package: targetId.package,
		namespace: targetId.namespace,
		functionPrefix: targetId.functionPrefix,
		constantPrefix: targetId.constantPrefix,
		cssPrefix: targetId.cssPrefix,
		features: existing?.features || {},
		generatedBy: GENERATED_BY,
	};

	return { replacements, persistPayload };
};

/**
 * Refresh composer.lock's content hash, which the package rename changes, and
 * regenerate the autoloader, when a composer.json is present.
 *
 * @param {string} root - Project root.
 * @return {void}
 */
const composerRefresh = (root) => {
	if (!fs.existsSync(path.join(root, 'composer.json'))) {
		return;
	}
	let lockFailed = false;
	const spin = ui.spinner('Running Composer...');
	spin.start();
	try {
		if (fs.existsSync(path.join(root, 'composer.lock'))) {
			try {
				execFileSync(
					'composer',
					[
						'update',
						'--lock',
						'--no-install',
						'--no-scripts',
						'--no-audit',
					],
					{ cwd: root, stdio: 'pipe' }
				);
			} catch {
				// Needs the network when Composer's cache is cold.
				lockFailed = true;
			}
		}
		execFileSync('composer', ['dump-autoload'], {
			cwd: root,
			stdio: 'pipe',
		});
		spin.succeed(
			lockFailed
				? 'Autoloader regenerated'
				: 'Lock file and autoloader refreshed'
		);
	} catch (err) {
		spin.fail('Composer failed');
		throw err;
	}
	if (lockFailed) {
		ui.warn(
			'Could not refresh composer.lock. Run `composer update --lock --no-install --no-scripts` before you commit.'
		);
	}
};

/**
 * Run the project's `lint:js:fix` script, when it has one. Renaming changes line
 * lengths, so code the formatter wrapped for the starter's name can need
 * rewrapping for the new one.
 *
 * @param {string} root - Project root.
 * @return {void}
 */
const formatJs = (root) => {
	const pkgPath = path.join(root, 'package.json');
	if (
		!fs.existsSync(pkgPath) ||
		!JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts?.['lint:js:fix']
	) {
		return;
	}
	const spin = ui.spinner('Running npm run lint:js:fix...');
	spin.start();
	try {
		execFileSync('npm', ['run', 'lint:js:fix'], {
			cwd: root,
			stdio: 'pipe',
		});
		spin.succeed('JavaScript formatted');
	} catch {
		spin.fail('npm run lint:js:fix failed. Run it to see what it reports.');
	}
};

/**
 * Build the ordered wizard steps for the setup flow.
 *
 * @param {Object} config - Per-project scaffold config.
 * @param {string} root   - Project root.
 * @param {Object} flags  - Parsed CLI flags.
 * @return {Array<Object>} Wizard steps.
 */
const setupSteps = (config, root, flags) => {
	const kind = config.kind || 'project';
	const steps = config.steps || {};
	const existing = readIdentityFile(root);
	if (!existing && validateName(config.source?.name)) {
		throw new Error(
			'Expected config.source.name to contain a valid starter name.'
		);
	}
	if (existing) {
		validateIdentity(existing);
	}

	return [
		{
			name: 'Confirm',
			async run(c) {
				if (existing) {
					ui.warn(
						`This ${kind} is already initialized (.wp-scaffold.json, name: "${existing.name}").`
					);
					const again = flags.yes
						? true
						: await ui.confirm({
								message: 'Run setup again anyway?',
								defaultValue: false,
							});
					if (!again) {
						c.cancelled = true;
						return;
					}
				}
				if (flags.yes) {
					return;
				}
				const go = await ui.confirm({
					message: `Set up this ${kind} now?`,
					defaultValue: false,
				});
				if (!go) {
					c.cancelled = true;
				}
			},
		},
		{
			name: 'Project name',
			skip: (c) => c.cancelled,
			async run(c) {
				if (flags.name) {
					const err = validateName(flags.name);
					if (err) {
						ui.error(`--name: ${err}`);
						c.cancelled = true;
						process.exitCode = 1;
						return;
					}
					c.name = flags.name.trim();
					return;
				}
				c.name = await ui.text({
					message: `Enter ${kind} name (shown in WordPress admin)`,
					validate: validateName,
				});
			},
		},
		{
			name: 'Review',
			skip: (c) => c.cancelled,
			async run(c) {
				const start = identityFromName(c.name, config, {});
				start.version =
					flags.version ??
					(existing && currentVersion(root, existing)) ??
					config.version ??
					DEFAULT_VERSION;

				const { id, confirmed } = await editIdentityFields(
					config,
					start,
					ui,
					flags,
					true
				);
				if (!confirmed) {
					c.cancelled = true;
					ui.warn('Setup cancelled. Nothing was changed.');
					return;
				}

				const ctx = contextFromIdentity(config, id, existing);
				c.target = id;
				c.version = id.version;
				c.replacements = ctx.replacements;
				c.persistPayload = ctx.persistPayload;
			},
		},
		{
			name: 'Select capabilities',
			skip: (c) => c.cancelled,
			async run(c) {
				const selection = await selectCapabilities(
					config,
					root,
					flags,
					existing || placeholderIdentity(config),
					Boolean(existing),
					ui
				);
				c.removeKeys = selection.removeKeys;
				c.wantOn = selection.wantOn;
			},
		},
		{
			name: 'Confirm changes',
			skip: (c) => c.cancelled,
			async run(c) {
				validatePaths(config, root, c.target);
				c.files = collectFiles(root).filter(
					(file) => file !== path.join(root, IDENTITY_FILE)
				);
				c.renames = planRenames(c.files, c.replacements);
				ui.info(`Apply identity ${c.target.name} (${c.version}).`);
				ui.info(
					`Enabled features: ${[...(c.wantOn || [])].join(', ') || '(none)'}`
				);
				ui.info(
					`Remove examples: ${[...(c.removeKeys || [])].join(', ') || '(none)'}`
				);
				if (
					!flags.yes &&
					!(await ui.confirm({
						message: 'Apply these changes?',
						defaultValue: true,
					}))
				) {
					c.cancelled = true;
				}
			},
		},
		{
			name: 'Apply identity',
			skip: (c) => c.cancelled,
			async run(c) {
				c.applicationStarted = true;
				const { writeFile, renameFile } = c.journal;
				const changed = replaceInFiles(
					c.files,
					c.replacements,
					writeFile
				);
				const renamed = executeRenames(c.renames, renameFile);
				const target = { ...c.target, kebab: c.target.textDomain };
				const files = (config.versionFiles || []).map((spec) => ({
					...spec,
					path:
						'function' === typeof spec.path
							? spec.path(target)
							: spec.path,
				}));
				applyVersion(root, files, c.version, ui, writeFile);
				syncPackageLock(root, writeFile);
				ui.success(
					`Updated ${changed} file(s), renamed ${renamed} file(s)`
				);
			},
		},
		{
			name: 'Apply capabilities',
			skip: (c) => c.cancelled,
			async run(c) {
				if (!existing && config.examples?.groups?.length) {
					applyExamples(
						config,
						root,
						ui,
						c.removeKeys || new Set(),
						c.journal
					);
					c.persistPayload.examples = {
						removed: [...(c.removeKeys || [])].sort(),
					};
				}
				const api = makeFeatureApi(root, c.persistPayload, ui);
				// Features that succeed stay undoable until setup commits.
				c.journal.record(retainJournal(api));
				const result = await toggleFeatures(config, root, {
					mode: 'scaffold',
					wantOn: c.wantOn || new Set(),
					flags: { ...flags, yes: true },
					api,
					ui,
				});
				if (result.failed.length) {
					const error = new Error(
						`Feature setup failed: ${result.failed.join(', ')}`
					);
					error.rollbackErrors = result.rollbackErrors;
					throw error;
				}
				c.persistPayload.features = result.finalMap;
			},
		},
		{
			name: 'Cleanup',
			// One-shot, like example removal: --reinit keeps any file the project
			// later creates at a target path.
			skip: (c) => c.cancelled || !steps.cleanup || Boolean(existing),
			async run(c) {
				runSetupCleanup(root, config.cleanup, ui, c.journal);
			},
		},
		{
			name: 'Refresh Composer files',
			skip: (c) => c.cancelled || !steps.composer,
			async run(c) {
				if (fs.existsSync(path.join(root, 'composer.json'))) {
					const vendor = path.join(root, 'vendor');
					if (fs.existsSync(vendor)) {
						// Composer owns an existing vendor/; rollback leaves it.
						c.vendorUntracked = true;
					} else {
						c.journal.record(() =>
							fs.rmSync(vendor, { recursive: true, force: true })
						);
					}
					const lock = path.join(root, 'composer.lock');
					if (fs.existsSync(lock)) {
						const original = fs.readFileSync(lock);
						c.journal.record(() =>
							fs.writeFileSync(lock, original)
						);
					}
				}
				composerRefresh(root);
			},
		},
		{
			// Once the marker exists, setup is complete and its changes are kept.
			name: 'Persist identity',
			skip: (c) => c.cancelled,
			async run(c) {
				writeIdentityFile(
					root,
					{
						...c.persistPayload,
						generatedAt: new Date().toISOString(),
					},
					ui,
					c.journal.writeFile
				);
				const leftover = c.journal.commit();
				c.projectSetupComplete = true;
				if (leftover) {
					c.leftoverTrash = path.relative(root, leftover);
					ui.warn(
						`Could not remove ${c.leftoverTrash}, which holds the files setup removed or replaced. Delete it before you commit.`
					);
				}
			},
		},
		{
			// Runs after the marker: a failed format only warns, and by then the
			// linter cannot rewrite the trash that rollback restores from.
			name: 'Format JavaScript',
			skip: (c) => c.cancelled,
			async run() {
				formatJs(root);
			},
		},
		{
			name: 'Git',
			skip: (c) => c.cancelled || !steps.git,
			async run(c) {
				const go = flags.yes
					? false
					: await ui.confirm({
							message:
								'Initialize a git repository? (removes any existing .git)',
							defaultValue: false,
						});
				if (go) {
					c.gitReady = initRepo(root, ui);
				}
			},
		},
		{
			name: 'Git hooks',
			// `husky` is the legacy alias for this gate; prefer `hooks`. Remove the
			// fallback once consumers migrate their scaffold.config to `steps.hooks`.
			skip: (c) =>
				c.cancelled || !c.gitReady || !(steps.hooks ?? steps.husky),
			async run() {
				const go = flags.yes
					? true
					: await ui.confirm({
							message:
								'Install git hooks (pre-commit lint + commit-msg)?',
							defaultValue: true,
						});
				if (go) {
					await installGitHooks(root, ui);
				}
			},
		},
		{
			name: 'Commit',
			skip: (c) => c.cancelled || !c.gitReady,
			async run(c) {
				if (c.leftoverTrash) {
					ui.warn(
						`Skipped the initial commit because ${c.leftoverTrash} is still there. Delete it, then commit.`
					);
					return;
				}
				commitAll(
					root,
					`Initialize project using ${config.repoUrl || GENERATED_BY}`,
					ui
				);
			},
		},
	];
};

/**
 * Undo a setup that failed before `.wp-scaffold.json` was written, and say what
 * happened. A failed undo keeps the trash folder so nothing else is lost.
 *
 * @param {Object} ctx   - Wizard context holding the setup journal.
 * @param {Error}  error - The failure.
 * @param {string} root  - Project root.
 * @return {Error} The error to rethrow: an AggregateError when some changes could not be undone.
 */
const undoSetup = (ctx, error, root) => {
	// A failed feature's own undo only rewrites files from memory, so the setup
	// journal can still roll back safely after `rollbackErrors`.
	const { errors, trash } = ctx.journal.rollback();
	const failures = [...(error?.rollbackErrors || []), ...errors];
	const trashPath = trash && path.relative(root, trash);
	if (failures.length) {
		const detail = failures.map((failure) => failure.message).join('; ');
		ui.warn(
			`Setup failed and some changes could not be undone (${detail}).${trash ? ` Files setup removed or replaced are kept in ${trashPath}.` : ''} Inspect the diff and restore the project from version control before running setup again.`
		);
		return new AggregateError(
			[error, ...failures],
			`${error?.message}; rollback failed: ${detail}`
		);
	}
	ui.warn(
		`Setup failed, so init undid the changes it made to the project. Fix the error and run setup again.${ctx.vendorUntracked ? ' Composer may have rewritten vendor/; the next successful setup regenerates it.' : ''}`
	);
	if (trash) {
		ui.warn(
			`Could not remove ${trashPath}; delete it before running setup again.`
		);
	}
	return error;
};

/**
 * Run the interactive setup flow.
 *
 * @param {Object} config - Per-project scaffold config.
 * @param {string} root   - Project root.
 * @param {Object} flags  - Parsed CLI flags.
 * @return {Promise<void>}
 */
const setupFlow = async (config, root, flags) => {
	validatePaths(config, root);
	// Never delete it here: it may hold the only copy of what a crashed setup removed.
	const leftover = fs.readdirSync(root).find(isTrash);
	if (leftover) {
		throw usageError(
			`Found ${leftover} from an earlier setup. It holds files that setup removed or replaced; if that setup did not finish, restore the project from version control first. Delete ${leftover}, then run setup again.`
		);
	}
	const kind = config.kind || 'project';
	ui.heading(`${cap(kind)} setup`);

	const ctx = { cancelled: false, journal: createJournal(root) };
	try {
		await new ui.Wizard(setupSteps(config, root, flags), ctx).run();
	} catch (error) {
		if (ctx.projectSetupComplete) {
			ui.warn(
				error instanceof ui.CancelledError
					? 'Project setup completed. Git setup was cancelled; finish it manually when ready.'
					: 'Project setup completed, but Git setup failed. Resolve the Git error and finish Git setup manually; do not rerun project setup.'
			);
		} else if (ctx.applicationStarted) {
			throw undoSetup(ctx, error, root);
		}
		throw error;
	}

	if (ctx.cancelled) {
		process.exitCode = process.exitCode || 130;
		ui.warn('\nNothing was changed.');
		return;
	}

	ui.heading('Done');
	ui.success(`Your new ${kind} is ready.`);
	if (config.docsUrl) {
		ui.info(`Docs: ${config.docsUrl}`);
	}
};

/**
 * Emit one machine-readable error line on stderr -- the `--json` failure
 * contract, shared with `wp-tooling add` via `formatErrorPayload`.
 *
 * @param {Error} err - The error to report.
 * @return {void}
 */
const emitJsonError = (err) => {
	process.stderr.write(`${JSON.stringify(formatErrorPayload(err))}\n`);
};

/**
 * `--list`: report the project's capabilities and optional features, in either
 * mode, without mutating anything. Human tables by default; a single JSON line
 * ({ mode, capabilities, features, warnings }) with `--json` -- the AI-facing
 * contract, so orchestrators never read the scaffold config to enumerate them.
 *
 * Feature `on` means the EFFECTIVE state in both modes: detected reality in
 * manage mode, `defaultOn || detected` (what a non-interactive setup would
 * enable) in setup mode. Detect probes are guarded: a throwing probe degrades
 * that feature to `on: null` plus a warning instead of breaking the contract.
 *
 * @param {Object}      config              - Per-project scaffold config.
 * @param {string}      root                - Project root.
 * @param {Object}      opts                - Options.
 * @param {string}      opts.mode           - 'setup' | 'manage'.
 * @param {boolean}     opts.json           - Emit machine-readable JSON.
 * @param {Object|null} opts.identity       - Parsed .wp-scaffold.json (manage only).
 * @param {string[]}    [opts.seedWarnings] - Warnings collected by the caller.
 * @return {void}
 */
const listFlow = (config, root, { mode, json, identity, seedWarnings }) => {
	const kind = config.kind || 'project';
	const warnings = [...(seedWarnings || [])];
	const manage = 'manage' === mode;

	const capabilityRows = listCapabilities(
		config,
		root,
		manage ? identity : null
	);
	if (
		manage &&
		capabilityRows.length &&
		capabilityRows.every((r) => null === r.intent)
	) {
		warnings.push(
			'capability selection was not recorded by this setup (older init); state is disk-detected only.'
		);
	}
	const capabilities = capabilityRows.map((r) =>
		manage
			? {
					key: r.key,
					label: r.label,
					category: r.category,
					module: r.module,
					present: r.present,
					intent: r.intent,
					drift: r.drift,
				}
			: {
					key: r.key,
					label: r.label,
					category: r.category,
					module: r.module,
					present: r.present,
				}
	);

	// Detection needs an identity on the api (probes read api.identity.*).
	// Pre-setup, the starter's own placeholder identity IS the on-disk reality.
	let apiIdentity = identity;
	if (!manage) {
		apiIdentity = config.source ? placeholderIdentity(config) : {};
	}
	const api = makeFeatureApi(root, apiIdentity, ui);
	const { map, errors } = safeDetectMap(config, api);
	errors.forEach(({ key, message }) =>
		warnings.push(`${key}: feature detect failed: ${message}`)
	);

	const persisted = (manage && identity && identity.features) || {};
	const features = (config.features || []).map((f) => {
		const detected = map[f.key];
		// Setup mode reports the non-interactive default: defaultOn || detected.
		let on = detected;
		if (!manage && f.defaultOn) {
			on = true;
		}
		const row = {
			key: f.key,
			label: f.label,
			description: f.description || '',
			on,
		};
		if (manage) {
			row.intent = Boolean(persisted[f.key]);
			row.drift = null === detected ? false : detected !== row.intent;
		}
		return row;
	});
	if (manage) {
		retiredKeys(config, persisted).forEach((key) =>
			warnings.push(
				`${key}: recorded in .wp-scaffold.json but no longer declared.`
			)
		);
	}

	if (json) {
		process.stdout.write(
			`${JSON.stringify({ mode, capabilities, features, warnings })}\n`
		);
		return;
	}

	ui.heading(
		`${cap(kind)} — ${manage ? 'status' : 'available capabilities'}`
	);
	showCapabilities(capabilityRows, ui, { mode });
	showStatus(features, [], ui);
	warnings.forEach((w) => ui.warn(w));
};

/**
 * Entry point. Called by each starter's `bin/init.js`.
 *
 * @param {Object}   config         - Per-project scaffold config.
 * @param {Object}   options        - Options.
 * @param {string}   options.root   - Project root (required).
 * @param {string[]} [options.argv] - CLI args (defaults to process args).
 * @return {Promise<void>}
 */
const run = async (config, options = {}) => {
	const root = options.root;
	const argv = options.argv || process.argv.slice(2);
	const kind = config.kind || 'project';

	if (!root) {
		throw new Error('init: options.root is required');
	}

	if (argv.includes('--help') || argv.includes('-h')) {
		printHelp(kind);
		return;
	}

	// Diagnostic timing + output capture (opt-in via WP_TOOLING_DEBUG); inert
	// when off. --help returns above, so it is intentionally not timed.
	// Flag values (e.g. --name=<value>) are caller-supplied and may be
	// sensitive, so only the fixed command name + structured context are
	// logged -- never raw argv (matches src/scaffolds/add.js).
	debug.start('init', { kind, cwd: root });
	let result = 'ok';
	try {
		// --list / --json: the read-only machine-query contract. Intercepted ahead
		// of every other flow so config and identity failures also answer in JSON
		// when asked to: one stdout line on success, one stderr line on failure.
		if (argv.includes('--list') || argv.includes('--json')) {
			const wantJson = argv.includes('--json');
			try {
				if (!argv.includes('--list')) {
					throw usageError('--json is only supported with --list');
				}
				// --manage is excluded: mode derives from identity/--reinit alone,
				// so accepting it here would silently ignore it. --yes is accepted
				// (and ignored) so scripted `--list --yes` calls keep working.
				const allowed = new Set([
					'--list',
					'--json',
					'--reinit',
					'--yes',
					'-y',
				]);
				const extra = argv.filter((arg) => !allowed.has(arg));
				if (extra.length) {
					throw usageError(
						`--list cannot be combined with: ${extra.join(' ')}`
					);
				}
				try {
					validateFeatures(config);
				} catch (err) {
					err.code = 'ECONFIG';
					throw err;
				}
				const seedWarnings = [];
				let identity = null;
				try {
					identity = readIdentityFile(root);
				} catch (err) {
					// A corrupt identity permits read-only setup inspection with
					// --reinit. Filesystem errors must still fail the query.
					if (
						!(err instanceof IdentityFileError) ||
						!argv.includes('--reinit')
					) {
						throw err;
					}
					// Read-only inspection is allowed; mutation still requires valid source tokens.
					seedWarnings.push(
						'.wp-scaffold.json is corrupt; restore a valid identity before running setup with --reinit.'
					);
				}
				const mode =
					identity && !argv.includes('--reinit') ? 'manage' : 'setup';
				listFlow(config, root, {
					mode,
					json: wantJson,
					identity: 'manage' === mode ? identity : null,
					seedWarnings,
				});
			} catch (err) {
				result = 'error';
				if (wantJson) {
					emitJsonError(err);
				} else {
					ui.error(err.message);
				}
				process.exitCode = 1;
			}
			return;
		}

		try {
			// Validate the feature manifest once, before touching disk, for both modes.
			try {
				validateFeatures(config);
			} catch (err) {
				ui.error(err.message);
				process.exitCode = 1;
				return;
			}

			// Mutating reinit needs the current tokens; a corrupt file cannot be guessed.
			let identity;
			try {
				identity = readIdentityFile(root);
			} catch (err) {
				ui.error(err.message);
				process.exitCode = 1;
				return;
			}

			// Manage mode: already scaffolded (unless forced to re-scaffold with --reinit).
			if (identity && !argv.includes('--reinit')) {
				await manageFlow(config, root, argv, identity, ui, () =>
					setupFlow(config, root, { yes: false })
				);
				return;
			}

			// Scaffold mode (no identity, or --reinit).
			const setupArgv = argv.filter((arg) => '--reinit' !== arg);
			const { flags, unknown } = parseFlags(setupArgv);
			if (unknown.length) {
				ui.error(`Unknown argument(s): ${unknown.join(' ')}`);
				process.exitCode = 1;
				return;
			}
			if (flags.yes && !flags.name) {
				ui.error('--yes requires --name=<name>.');
				process.exitCode = 1;
				return;
			}

			validateSetupFlags(config, flags);
			if (
				identity &&
				(flags.keepExamples || undefined !== flags.removeExamples)
			) {
				throw usageError(
					'Examples are a one-shot setup choice; reinit preserves the original selection.'
				);
			}
			await setupFlow(config, root, flags);
		} catch (err) {
			if (err instanceof ui.CancelledError) {
				result = 'cancelled';
				ui.warn('\nCancelled.');
				process.exitCode = 130;
				return;
			}
			if (err instanceof IdentityFileError || 'EUSAGE' === err.code) {
				// Usage errors and mid-flow identity corruption are reported to the caller.
				result = 'error';
				ui.error(err.message);
				process.exitCode = 1;
				return;
			}
			result = 'error';
			process.exitCode = 1;
			throw err;
		}
	} finally {
		debug.finish({
			result: 'ok' === result && process.exitCode ? 'error' : result,
		});
	}
};

module.exports = { run, makeFeatureApi };
