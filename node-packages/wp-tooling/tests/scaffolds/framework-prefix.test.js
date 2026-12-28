/**
 * Generated PHP follows a Strauss-prefixed rtcamp/wp-primitives: the unit
 * helpers, then the bundled scaffolds end to end.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
	frameworkPrefix,
	prefixFramework,
} = require('../../src/scaffolds/framework-prefix');
const { ScaffoldRegistry } = require('../../src/scaffolds/registry');

const PREFIXED = {
	require: { php: '^8.2', 'rtcamp/wp-primitives': '^2.2.0' },
	autoload: { 'psr-4': { 'Acme\\Blog\\': 'inc/' } },
	extra: {
		strauss: {
			target_directory: 'vendor',
			namespace_prefix: 'Acme\\Blog\\Vendor\\',
			packages: ['rtcamp/wp-primitives'],
		},
	},
};

describe('frameworkPrefix', () => {
	it('returns the namespace prefix when wp-primitives is listed', () => {
		expect(frameworkPrefix(PREFIXED)).toBe('Acme\\Blog\\Vendor\\');
	});

	it('falls back to the require list when packages is not set', () => {
		const composer = structuredClone(PREFIXED);
		delete composer.extra.strauss.packages;
		expect(frameworkPrefix(composer)).toBe('Acme\\Blog\\Vendor\\');
	});

	it('adds a missing trailing separator', () => {
		const composer = structuredClone(PREFIXED);
		composer.extra.strauss.namespace_prefix = 'Acme\\Blog\\Vendor';
		expect(frameworkPrefix(composer)).toBe('Acme\\Blog\\Vendor\\');
	});

	it.each([
		['no composer.json', null],
		['no extra.strauss', { require: PREFIXED.require }],
		[
			'wp-primitives not in packages',
			{
				...PREFIXED,
				extra: {
					strauss: {
						namespace_prefix: 'Acme\\Blog\\Vendor\\',
						packages: ['league/container'],
					},
				},
			},
		],
		[
			'wp-primitives excluded from prefixing',
			{
				...PREFIXED,
				extra: {
					strauss: {
						namespace_prefix: 'Acme\\Blog\\Vendor\\',
						exclude_from_prefix: {
							packages: ['rtcamp/wp-primitives'],
						},
					},
				},
			},
		],
		[
			'no namespace_prefix',
			{ ...PREFIXED, extra: { strauss: { packages: [] } } },
		],
	])('returns an empty prefix with %s', (label, composer) => {
		expect(frameworkPrefix(composer)).toBe('');
	});
});

describe('prefixFramework', () => {
	const prefix = 'Acme\\Blog\\Vendor\\';

	it('prefixes imports and fully qualified names', () => {
		const source = [
			'use rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;',
			'function cache(): \\rtCamp\\WPPrimitives\\Utils\\Cache {}',
		].join('\n');
		expect(prefixFramework(source, prefix)).toBe(
			[
				'use Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;',
				'function cache(): \\Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache {}',
			].join('\n')
		);
	});

	it('leaves already prefixed names alone', () => {
		const source =
			'use Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache;';
		expect(prefixFramework(source, prefix)).toBe(source);
	});

	it('changes nothing without a prefix', () => {
		const source = 'use rtCamp\\WPPrimitives\\Utils\\Cache;';
		expect(prefixFramework(source, '')).toBe(source);
	});
});

describe('bundled scaffolds in a Strauss-prefixed project', () => {
	let registry;
	const dirs = [];

	beforeAll(async () => {
		registry = new ScaffoldRegistry({
			defaultsDir: path.join(__dirname, '..', '..', 'scaffolds'),
		});
		await registry.scan();
	});

	afterEach(() => {
		for (const dir of dirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	function project(composer) {
		const dir = fs.mkdtempSync(
			path.join(os.tmpdir(), 'wp-tooling-prefix-')
		);
		dirs.push(dir);
		fs.writeFileSync(
			path.join(dir, 'composer.json'),
			JSON.stringify(composer),
			'utf8'
		);
		return dir;
	}

	it('writes the prefixed import into wp/cpt', async () => {
		const cwd = project(PREFIXED);
		const result = await registry.execute(
			'wp/cpt',
			{ slug: 'book', singular: 'Book', plural: 'Books', class: 'Book' },
			{ cwd }
		);
		const file = result.engine.wrote.find((name) =>
			name.endsWith('Book.php')
		);
		const php = fs.readFileSync(path.join(cwd, file), 'utf8');
		expect(php).toContain(
			'use Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;'
		);
		expect(php).not.toMatch(/(^|[^\w\\])rtCamp\\WPPrimitives\\/m);
	});

	it('prefixes the utility/cache wiring snippet', async () => {
		const cwd = project(PREFIXED);
		const result = await registry.execute(
			'utility/cache',
			{ base_path: 'inc' },
			{ cwd, dryRun: true }
		);
		const snippet = result.ai.wiring[0].snippet;
		expect(snippet).toContain(
			'\\Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache'
		);
		expect(snippet).not.toMatch(/(^|[^\w\\])\\rtCamp\\WPPrimitives\\/m);
	});

	it('keeps the unprefixed name in a project without Strauss', async () => {
		const composer = structuredClone(PREFIXED);
		delete composer.extra;
		const cwd = project(composer);
		const result = await registry.execute(
			'wp/cpt',
			{ slug: 'book', singular: 'Book', plural: 'Books', class: 'Book' },
			{ cwd }
		);
		const file = result.engine.wrote.find((name) =>
			name.endsWith('Book.php')
		);
		expect(fs.readFileSync(path.join(cwd, file), 'utf8')).toContain(
			'use rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;'
		);
	});
});
