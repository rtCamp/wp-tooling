'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
	resolveConfig,
	mergeConfig,
	DEFAULTS,
} = require('../../src/perf/config');
const { RunnerError } = require('../../src/perf/errors');

const FIXTURES = path.join(__dirname, 'fixtures');

/**
 * Run `fn` and return whatever it throws (or null). Keeps assertions out of a
 * catch block, which `jest/no-conditional-expect` forbids.
 *
 * @param {() => unknown} fn Function expected to throw.
 * @return {Error|null} The thrown error, or null if it did not throw.
 */
function grab(fn) {
	try {
		fn();
	} catch (err) {
		return err;
	}
	return null;
}

describe('resolveConfig — default path', () => {
	test('reads urls and every section from the default .perfrc.json', () => {
		const r = resolveConfig({ cwd: FIXTURES });
		expect(r.urls).toEqual([
			'http://localhost:8888/',
			'http://localhost:8888/?p=1',
		]);
		expect(r.configPath).toBe(path.join(FIXTURES, '.perfrc.json'));
		expect(r.config.lighthouse.enabled).toBe(true);
		expect(r.config.server.enabled).toBe(true);
		expect(r.config.server.shim).toBe('server-profile.php');
	});
});

describe('resolveConfig — --config', () => {
	test('resolves a custom --config path relative to cwd', () => {
		const r = resolveConfig({
			cwd: FIXTURES,
			configPath: 'partial.perfrc.json',
		});
		expect(r.configPath).toBe(path.join(FIXTURES, 'partial.perfrc.json'));
		expect(r.urls).toEqual(['http://localhost:8888/']);
	});
});

describe('resolveConfig — --url precedence', () => {
	test('--url replaces the config urls[] entirely, other sections still come from the file', () => {
		const r = resolveConfig({
			cwd: FIXTURES,
			urls: ['http://example.test/'],
		});
		expect(r.urls).toEqual(['http://example.test/']);
		expect(r.config.urls).toEqual(['http://example.test/']);
		// Non-urls sections still come from the config file.
		expect(r.config.server.enabled).toBe(true);
	});

	test('a missing config file + --url falls back to defaults with configPath null', () => {
		const r = resolveConfig({
			cwd: FIXTURES,
			configPath: 'does-not-exist.json',
			urls: ['http://example.test/'],
		});
		expect(r.configPath).toBeNull();
		expect(r.urls).toEqual(['http://example.test/']);
		expect(r.config.lighthouse).toEqual(DEFAULTS.lighthouse);
		expect(r.config.server.enabled).toBe(false);
	});
});

describe('resolveConfig — errors', () => {
	test('a missing config with no --url throws ENOURLS with the install hint', () => {
		const err = grab(() =>
			resolveConfig({ cwd: FIXTURES, configPath: 'does-not-exist.json' })
		);
		expect(err).toBeInstanceOf(RunnerError);
		expect(err.code).toBe('ENOURLS');
		expect(err.message).toMatch(/wp-tooling add setup\/perf/);
	});

	test('empty urls with no --url throws ENOURLS', () => {
		const err = grab(() =>
			resolveConfig({
				cwd: FIXTURES,
				configPath: '.perfrc.no-urls.json',
			})
		);
		expect(err.code).toBe('ENOURLS');
	});

	test('malformed JSON throws EBADJSON even when --url is given', () => {
		const err = grab(() =>
			resolveConfig({
				cwd: FIXTURES,
				configPath: 'malformed.perfrc.json',
				urls: ['http://example.test/'],
			})
		);
		expect(err).toBeInstanceOf(RunnerError);
		expect(err.code).toBe('EBADJSON');
	});

	test('a config path that is a directory throws ECONFIGREAD, not a silent fallback', () => {
		const err = grab(() =>
			resolveConfig({ cwd: FIXTURES, configPath: '.' })
		);
		expect(err).toBeInstanceOf(RunnerError);
		expect(err.code).toBe('ECONFIGREAD');
	});

	test('a config path that is a directory throws ECONFIGREAD even when --url is given', () => {
		const err = grab(() =>
			resolveConfig({
				cwd: FIXTURES,
				configPath: '.',
				urls: ['http://example.test/'],
			})
		);
		expect(err).toBeInstanceOf(RunnerError);
		expect(err.code).toBe('ECONFIGREAD');
	});
});

describe('resolveConfig — field validation', () => {
	let dir;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-config-'));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	/**
	 * Write `raw` as the config and resolve it with a --url, returning the error.
	 *
	 * @param {unknown} raw Config value to serialise.
	 * @return {Error|null} The thrown error, or null.
	 */
	function resolveRaw(raw) {
		fs.writeFileSync(path.join(dir, '.perfrc.json'), JSON.stringify(raw));
		return grab(() =>
			resolveConfig({ cwd: dir, urls: ['http://example.test/'] })
		);
	}

	test.each([
		[{ server: { enabled: 'false' } }, 'server.enabled', 'a boolean'],
		[
			{ lighthouse: { categories: 'performance' } },
			'lighthouse.categories',
			'array',
		],
		[{ lighthouse: { topAudits: '5' } }, 'lighthouse.topAudits', 'number'],
		[{ webVitals: { settleMs: -1 } }, 'webVitals.settleMs', 'number'],
		[{ webVitals: { runs: 0 } }, 'webVitals.runs', 'a positive integer'],
		[{ webVitals: { runs: 2.5 } }, 'webVitals.runs', 'a positive integer'],
		[{ webVitals: { runs: '5' } }, 'webVitals.runs', 'a positive integer'],
		[{ webVitals: { cpuSlowdown: 0.5 } }, 'webVitals.cpuSlowdown', '1 or'],
		[{ webVitals: { cpuSlowdown: '4' } }, 'webVitals.cpuSlowdown', '1 or'],
		[{ webVitals: { viewport: '1350x940' } }, 'webVitals.viewport', 'null'],
		[
			{ webVitals: { viewport: { width: 1 } } },
			'webVitals.viewport',
			'null',
		],
		[{ webVitals: { click: true } }, 'webVitals.click', 'a string'],
		[{ webVitals: { details: 'yes' } }, 'webVitals.details', 'a boolean'],
		[{ server: { command: [] } }, 'server.command', 'array'],
		[{ server: { shim: 42 } }, 'server.shim', 'a string'],
		[{ thresholds: { cwv: 'bad' } }, 'thresholds.cwv', '"poor"'],
		[{ server: 'yes' }, 'server', 'an object'],
		[{ urls: 'http://x/' }, 'urls', 'an array'],
		[['http://x/'], '(root)', 'an object'],
	])('%j throws EBADCONFIG naming %s', (raw, field, expected) => {
		const err = resolveRaw(raw);
		expect(err).toBeInstanceOf(RunnerError);
		expect(err.code).toBe('EBADCONFIG');
		expect(err.message).toContain(`"${field}" must be`);
		expect(err.message).toContain(expected);
	});

	test('valid fields and unknown keys pass through', () => {
		expect(
			resolveRaw({
				server: { enabled: true, top: 0, futureKey: 'x' },
				thresholds: { cwv: 'never', lighthousePerformance: 0.9 },
			})
		).toBeNull();
	});
});

describe('resolveConfig — config option', () => {
	test('replaces the file, merged over the defaults the same way', () => {
		const webVitals = {
			runs: 5,
			cpuSlowdown: 1.5,
			viewport: { width: 1350, height: 940 },
			click: 'button',
			details: true,
		};
		const r = resolveConfig({
			cwd: FIXTURES,
			config: { urls: ['http://example.test/'], webVitals },
		});
		expect(r.configPath).toBeNull();
		expect(r.urls).toEqual(['http://example.test/']);
		expect(r.config.webVitals).toEqual({
			...DEFAULTS.webVitals,
			...webVitals,
		});
		// The fixture file here turns the server layer on.
		expect(r.config.server).toEqual(DEFAULTS.server);
	});

	test('treats an undefined value as not set', () => {
		const { config } = resolveConfig({
			urls: ['http://example.test/'],
			config: {
				webVitals: { runs: undefined, click: 'button' },
				lighthouse: { enabled: undefined },
				thresholds: { lighthousePerformance: undefined },
			},
		});
		expect(config.webVitals).toEqual({
			...DEFAULTS.webVitals,
			click: 'button',
		});
		expect(config.lighthouse).toEqual(DEFAULTS.lighthouse);
		expect(config.thresholds).toEqual(DEFAULTS.thresholds);
	});

	test('reads no file, so an unreadable config path does not matter', () => {
		expect(
			resolveConfig({
				cwd: FIXTURES,
				configPath: 'malformed.perfrc.json',
				config: { urls: ['http://example.test/'] },
			}).urls
		).toEqual(['http://example.test/']);
	});

	test.each([
		[{ webVitals: { runs: 0 } }, 'webVitals.runs'],
		[null, '(root)'],
	])('%j throws EBADCONFIG naming %s', (config, field) => {
		const err = grab(() =>
			resolveConfig({ config, urls: ['http://example.test/'] })
		);
		expect(err.code).toBe('EBADCONFIG');
		expect(err.message).toContain(`"${field}" must be`);
	});

	test('without urls throws ENOURLS', () => {
		const err = grab(() => resolveConfig({ cwd: FIXTURES, config: {} }));
		expect(err.code).toBe('ENOURLS');
	});
});

describe('mergeConfig', () => {
	test('merges a partial section over its defaults without touching others', () => {
		const merged = mergeConfig({
			urls: ['http://x/'],
			lighthouse: { enabled: false },
		});
		expect(merged.lighthouse).toEqual({
			enabled: false,
			categories: DEFAULTS.lighthouse.categories,
			topAudits: DEFAULTS.lighthouse.topAudits,
		});
		expect(merged.webVitals).toEqual(DEFAULTS.webVitals);
		expect(merged.server).toEqual(DEFAULTS.server);
		expect(merged.thresholds).toEqual(DEFAULTS.thresholds);
	});

	test('tolerates null/undefined/non-object input', () => {
		expect(mergeConfig(null)).toEqual({ ...DEFAULTS });
		expect(mergeConfig(undefined)).toEqual({ ...DEFAULTS });
		expect(mergeConfig('nope').urls).toEqual([]);
	});

	test('filters non-string / empty entries out of urls', () => {
		expect(mergeConfig({ urls: ['a', '', 42, null, 'b'] }).urls).toEqual([
			'a',
			'b',
		]);
	});
});
