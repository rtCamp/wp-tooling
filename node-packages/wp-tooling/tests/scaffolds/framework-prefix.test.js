'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { prefixFramework } = require('../../src/scaffolds/framework-prefix');
const { ScaffoldRegistry } = require('../../src/scaffolds/registry');

const BASE = {
	name: 'acme/blog-features',
	require: { 'rtcamp/wp-primitives': '^2.2.0' },
	autoload: { 'psr-4': { 'Acme\\Blog\\': 'inc/' } },
};

const withStrauss = (strauss) => ({ ...BASE, extra: { strauss } });
const PREFIXED = withStrauss({
	namespace_prefix: 'Acme\\Blog\\Vendor\\',
	packages: ['rtcamp/wp-primitives'],
});

describe('scaffolds in a Strauss-prefixed project', () => {
	let registry;
	let cwd;

	beforeAll(async () => {
		registry = new ScaffoldRegistry({
			defaultsDir: path.join(__dirname, '..', '..', 'scaffolds'),
		});
		await registry.scan();
	});

	beforeEach(() => {
		cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-tooling-prefix-'));
	});

	afterEach(() => {
		fs.rmSync(cwd, { recursive: true, force: true });
	});

	function execute(composer, id, inputs) {
		fs.writeFileSync(
			path.join(cwd, 'composer.json'),
			JSON.stringify(composer)
		);
		return registry.execute(id, inputs, { cwd });
	}

	it.each([
		['the configured prefix', PREFIXED, 'Acme\\Blog\\Vendor\\'],
		[
			'a prefix that has a leading but no trailing backslash',
			withStrauss({
				namespace_prefix: '\\Acme\\Blog\\Vendor',
				packages: ['rtcamp/wp-primitives'],
			}),
			'Acme\\Blog\\Vendor\\',
		],
		['no prefix without Strauss', BASE, ''],
		[
			'no prefix when Strauss skips wp-primitives',
			withStrauss({
				namespace_prefix: 'Acme\\Blog\\Vendor\\',
				packages: ['league/container'],
			}),
			'',
		],
	])('imports the framework with %s', async (label, composer, prefix) => {
		const { engine } = await execute(composer, 'wp/cpt', {
			slug: 'book',
			singular: 'Book',
			plural: 'Books',
			class: 'Book',
		});
		const file = engine.wrote.find((name) => name.endsWith('Book.php'));
		expect(fs.readFileSync(path.join(cwd, file), 'utf8')).toContain(
			`use ${prefix}rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;`
		);
	});

	it('prefixes fully qualified names in wiring snippets', async () => {
		const { ai } = await execute(PREFIXED, 'utility/cache', {
			base_path: 'inc',
		});
		expect(ai.wiring[0].snippet).toContain(
			'\\Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache'
		);
	});

	it('leaves names that already have the prefix alone', () => {
		const code =
			'use Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache;';
		expect(prefixFramework(code, PREFIXED)).toBe(code);
	});
});
