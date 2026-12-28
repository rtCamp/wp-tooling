/**
 * Generated PHP follows a Strauss-prefixed rtcamp/wp-primitives: detection,
 * the rewrite, then the bundled scaffolds end to end.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const {
	frameworkNamespace,
	rewriteFramework,
} = require('../../src/scaffolds/framework-prefix');
const { ScaffoldRegistry } = require('../../src/scaffolds/registry');

const UNPREFIXED = 'rtCamp\\WPPrimitives';

const BASE = {
	name: 'acme/blog-features',
	require: { php: '^8.2', 'rtcamp/wp-primitives': '^2.2.0' },
	autoload: { 'psr-4': { 'Acme\\Blog\\': 'inc/' } },
};

const EXPLICIT = {
	...BASE,
	extra: {
		strauss: {
			target_directory: 'vendor',
			namespace_prefix: 'Acme\\Blog\\Vendor\\',
			packages: ['rtcamp/wp-primitives'],
		},
	},
};

const dirs = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function project(composer, installed) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-tooling-prefix-'));
	dirs.push(dir);
	fs.writeFileSync(path.join(dir, 'composer.json'), JSON.stringify(composer));
	if (installed) {
		const pkg = path.join(dir, installed.dir, 'rtcamp', 'wp-primitives');
		fs.mkdirSync(path.join(pkg, 'inc'), { recursive: true });
		fs.writeFileSync(
			path.join(pkg, 'composer.json'),
			JSON.stringify({
				autoload: { 'psr-4': { 'rtCamp\\WPPrimitives\\': 'inc/' } },
			})
		);
		fs.writeFileSync(
			path.join(pkg, 'inc', 'Container.php'),
			`<?php\n\nnamespace ${installed.namespace};\n\nfinal class Container {}\n`
		);
	}
	return dir;
}

describe('frameworkNamespace', () => {
	it('keeps the original namespace in a project without Strauss', () => {
		expect(frameworkNamespace(project(BASE), BASE)).toBe(UNPREFIXED);
	});

	it('keeps the original namespace without a composer.json', () => {
		expect(frameworkNamespace(project(BASE), null)).toBe(UNPREFIXED);
	});

	it('uses an explicit namespace_prefix', () => {
		expect(frameworkNamespace(project(EXPLICIT), EXPLICIT)).toBe(
			'Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives'
		);
	});

	it('infers the prefix from the first PSR-4 key, like Strauss', () => {
		const composer = { ...BASE, extra: { strauss: {} } };
		expect(frameworkNamespace(project(composer), composer)).toBe(
			'Acme\\Blog\\rtCamp\\WPPrimitives'
		);
	});

	it('infers the prefix from the package name without an autoload key', () => {
		const composer = { ...BASE, autoload: {}, extra: { strauss: {} } };
		expect(frameworkNamespace(project(composer), composer)).toBe(
			'Acme\\Blog_Features\\rtCamp\\WPPrimitives'
		);
	});

	it('reads a Mozart dep_namespace', () => {
		const composer = {
			...BASE,
			extra: { mozart: { dep_namespace: 'Acme\\Deps\\' } },
		};
		expect(frameworkNamespace(project(composer), composer)).toBe(
			'Acme\\Deps\\rtCamp\\WPPrimitives'
		);
	});

	it.each([
		[
			'a dev dependency',
			{ 'require-dev': { 'brianhenryie/strauss': '*' } },
		],
		[
			'a phar run from scripts',
			{ scripts: { 'prefix-namespaces': '@php bin/strauss.phar' } },
		],
	])('detects Strauss run as %s, with no extra config', (label, extra) => {
		const composer = { ...BASE, ...extra };
		expect(frameworkNamespace(project(composer), composer)).toBe(
			'Acme\\Blog\\rtCamp\\WPPrimitives'
		);
	});

	it.each([
		['not in packages', { packages: ['league/container'] }],
		[
			'excluded from prefixing',
			{ exclude_from_prefix: { packages: ['rtcamp/wp-primitives'] } },
		],
		[
			'excluded from copying',
			{ exclude_from_copy: { packages: ['rtcamp/wp-primitives'] } },
		],
		[
			'in an excluded namespace',
			{ exclude_from_prefix: { namespaces: ['rtCamp\\'] } },
		],
	])(
		'keeps the original namespace when wp-primitives is %s',
		(label, cfg) => {
			const composer = {
				...BASE,
				extra: {
					strauss: { namespace_prefix: 'Acme\\Deps\\', ...cfg },
				},
			};
			expect(frameworkNamespace(project(composer), composer)).toBe(
				UNPREFIXED
			);
		}
	);

	it('prefers the installed copy in the default vendor-prefixed directory', () => {
		const composer = { ...BASE, extra: { strauss: {} } };
		const cwd = project(composer, {
			dir: 'vendor-prefixed',
			namespace: 'Acme\\Installed\\rtCamp\\WPPrimitives',
		});
		expect(frameworkNamespace(cwd, composer)).toBe(
			'Acme\\Installed\\rtCamp\\WPPrimitives'
		);
	});

	it('follows a namespace replacement pattern through the installed copy', () => {
		const cwd = project(EXPLICIT, {
			dir: 'vendor',
			namespace: 'Acme\\Primitives',
		});
		expect(frameworkNamespace(cwd, EXPLICIT)).toBe('Acme\\Primitives');
	});

	it('trusts an unprefixed copy outside vendor', () => {
		const composer = { ...BASE, extra: { strauss: {} } };
		const cwd = project(composer, {
			dir: 'vendor-prefixed',
			namespace: UNPREFIXED,
		});
		expect(frameworkNamespace(cwd, composer)).toBe(UNPREFIXED);
	});

	it('falls back to the config while the installed copy is still unprefixed', () => {
		const cwd = project(EXPLICIT, { dir: 'vendor', namespace: UNPREFIXED });
		expect(frameworkNamespace(cwd, EXPLICIT)).toBe(
			'Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives'
		);
	});
});

describe('rewriteFramework', () => {
	const namespace = 'Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives';

	it('rewrites imports and fully qualified names', () => {
		const source = [
			'use rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;',
			'function cache(): \\rtCamp\\WPPrimitives\\Utils\\Cache {}',
		].join('\n');
		expect(rewriteFramework(source, namespace)).toBe(
			[
				'use Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;',
				'function cache(): \\Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache {}',
			].join('\n')
		);
	});

	it('leaves already prefixed names alone', () => {
		const source = `use ${namespace}\\Utils\\Cache;`;
		expect(rewriteFramework(source, namespace)).toBe(source);
	});

	it('changes nothing for the original namespace', () => {
		const source = 'use rtCamp\\WPPrimitives\\Utils\\Cache;';
		expect(rewriteFramework(source, UNPREFIXED)).toBe(source);
	});
});

describe('bundled scaffolds', () => {
	let registry;

	beforeAll(async () => {
		registry = new ScaffoldRegistry({
			defaultsDir: path.join(__dirname, '..', '..', 'scaffolds'),
		});
		await registry.scan();
	});

	async function generateBook(composer) {
		const cwd = project(composer);
		const result = await registry.execute(
			'wp/cpt',
			{ slug: 'book', singular: 'Book', plural: 'Books', class: 'Book' },
			{ cwd }
		);
		const file = result.engine.wrote.find((name) =>
			name.endsWith('Book.php')
		);
		return fs.readFileSync(path.join(cwd, file), 'utf8');
	}

	it('writes the prefixed import into wp/cpt', async () => {
		const php = await generateBook(EXPLICIT);
		expect(php).toContain(
			'use Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;'
		);
		expect(php).not.toMatch(/(^|[^\w\\])rtCamp\\WPPrimitives\\/m);
	});

	it('writes the inferred prefix when namespace_prefix is not set', async () => {
		const php = await generateBook({ ...BASE, extra: { strauss: {} } });
		expect(php).toContain(
			'use Acme\\Blog\\rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;'
		);
	});

	it('prefixes the utility/cache wiring snippet', async () => {
		const result = await registry.execute(
			'utility/cache',
			{ base_path: 'inc' },
			{ cwd: project(EXPLICIT), dryRun: true }
		);
		const snippet = result.ai.wiring[0].snippet;
		expect(snippet).toContain(
			'\\Acme\\Blog\\Vendor\\rtCamp\\WPPrimitives\\Utils\\Cache'
		);
		expect(snippet).not.toMatch(/(^|[^\w\\])\\rtCamp\\WPPrimitives\\/m);
	});

	it('keeps the original import in a project without Strauss', async () => {
		expect(await generateBook(BASE)).toContain(
			'use rtCamp\\WPPrimitives\\Contracts\\Abstracts\\AbstractPostType;'
		);
	});
});
