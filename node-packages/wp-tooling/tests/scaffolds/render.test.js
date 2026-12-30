/**
 * Tests for src/scaffolds/render.js.
 *
 * Covers placeholder substitution, undefined-placeholder errors,
 * HTML-escape disabled (critical for code generation), and the four
 * input transforms.
 */

'use strict';

const {
	render,
	collectPlaceholders,
	applyTransform,
	RenderError,
} = require('../../src/scaffolds/render');

describe('render', () => {
	it('substitutes a single placeholder', () => {
		expect(render('Hello {{name}}', { name: 'world' })).toBe('Hello world');
	});

	it('substitutes multiple placeholders', () => {
		expect(render('{{a}}/{{b}}.php', { a: 'src', b: 'Foo' })).toBe(
			'src/Foo.php'
		);
	});

	it('substitutes the same placeholder repeatedly', () => {
		expect(render('{{x}}-{{x}}', { x: 'q' })).toBe('q-q');
	});

	it('accepts whitespace inside braces', () => {
		expect(render('{{ name }}', { name: 'w' })).toBe('w');
	});

	it('throws ERENDERFAIL on undefined placeholder', () => {
		expect(() => render('{{missing}}', {})).toThrow(RenderError);
		let err;
		try {
			render('{{missing}}', {});
		} catch (caught) {
			err = caught;
		}
		expect(err.code).toBe('ERENDERFAIL');
		expect(err.placeholder).toBe('missing');
	});

	it('does NOT HTML-escape (critical for code generation)', () => {
		const out = render('echo {{html}};', {
			html: '<script>alert(1)</script>',
		});
		expect(out).toBe('echo <script>alert(1)</script>;');
	});

	it('treats null vars argument as empty', () => {
		expect(() => render('{{x}}', null)).toThrow(RenderError);
	});

	it('passes through templates with no placeholders', () => {
		expect(render('static text', {})).toBe('static text');
	});

	it('throws on non-string template', () => {
		expect(() => render(123, {})).toThrow(RenderError);
	});
});

describe('collectPlaceholders', () => {
	it('lists unique placeholders in first-appearance order', () => {
		expect(collectPlaceholders('{{a}}/{{b}}/{{a}}/{{c}}')).toEqual([
			'a',
			'b',
			'c',
		]);
	});

	it('returns empty array for templates with no placeholders', () => {
		expect(collectPlaceholders('plain text')).toEqual([]);
	});

	it('returns empty for non-string input', () => {
		expect(collectPlaceholders(null)).toEqual([]);
	});

	it('includes section flags and inverted sections', () => {
		expect(
			collectPlaceholders('{{#flag}}x{{/flag}}{{^other}}y{{/other}}{{z}}')
		).toEqual(expect.arrayContaining(['flag', 'other', 'z']));
	});
});

describe('render — sections', () => {
	it('keeps inner content when section flag is truthy ("true")', () => {
		expect(render('a{{#f}}B{{/f}}c', { f: 'true' })).toBe('aBc');
	});

	it('drops inner content when section flag is falsy ("false")', () => {
		expect(render('a{{#f}}B{{/f}}c', { f: 'false' })).toBe('ac');
	});

	it('treats empty string, "no", "0" as falsy', () => {
		expect(render('a{{#f}}x{{/f}}b', { f: '' })).toBe('ab');
		expect(render('a{{#f}}x{{/f}}b', { f: 'no' })).toBe('ab');
		expect(render('a{{#f}}x{{/f}}b', { f: '0' })).toBe('ab');
	});

	it('treats arbitrary non-empty value as truthy', () => {
		expect(render('a{{#f}}x{{/f}}b', { f: 'yes' })).toBe('axb');
		expect(render('a{{#f}}x{{/f}}b', { f: 'singleton' })).toBe('axb');
	});

	it('inverted section renders when flag is falsy', () => {
		expect(render('a{{^f}}B{{/f}}c', { f: 'false' })).toBe('aBc');
		expect(render('a{{^f}}B{{/f}}c', { f: 'true' })).toBe('ac');
	});

	it('substitutes variables inside a truthy section', () => {
		expect(
			render('{{#f}}use {{ns}};{{/f}}', { f: 'true', ns: 'Foo\\Bar' })
		).toBe('use Foo\\Bar;');
	});

	it('throws ERENDERFAIL when section flag is undefined', () => {
		expect(() => render('{{#missing}}x{{/missing}}', {})).toThrow(
			RenderError
		);
	});

	it('handles multi-line section content (singleton use-case)', () => {
		const tpl =
			'class X {\n{{#singleton}}\n\tuse Singleton;\n\n\tpublic function setup(): void {}\n\n{{/singleton}}\t/**\n\t * method\n\t */\n}';
		expect(render(tpl, { singleton: 'true' })).toContain('use Singleton;');
		expect(render(tpl, { singleton: 'false' })).not.toContain(
			'use Singleton;'
		);
	});

	it('tolerates whitespace inside section tags', () => {
		expect(render('a{{# f }}B{{/ f }}c', { f: 'true' })).toBe('aBc');
		expect(render('a{{^ f }}B{{/ f }}c', { f: 'true' })).toBe('ac');
	});

	it('leaves an unclosed section tag verbatim', () => {
		expect(render('a{{#f}}B', { f: 'true' })).toBe('a{{#f}}B');
		expect(render('a{{/f}}b', { f: 'true' })).toBe('a{{/f}}b');
	});

	it('resolves a template of unclosed section tags in linear time', () => {
		// Regression guard: the old {{#key}}([\s\S]*?){{/key}} pattern rescanned
		// to end-of-string per opening tag, so this input was quadratic.
		const tpl = '{{#a}}'.repeat(20000);
		const started = Date.now();
		expect(render(tpl, {})).toBe(tpl);
		expect(Date.now() - started).toBeLessThan(1000);
	});
});

describe('applyTransform', () => {
	it('escapes PHP single-quoted text without changing double quotes', () => {
		expect(applyTransform('Editor\'s "guide" \\ notes', 'php-escape')).toBe(
			'Editor\\\'s "guide" \\\\ notes'
		);
	});

	it('escapes JavaScript apostrophes and control characters', () => {
		expect(applyTransform("Editor's\n\\notes", 'js-string')).toBe(
			'"Editor\'s\\n\\\\notes"'
		);
	});

	it.each([
		['.', '__DIR__'],
		['./', '__DIR__'],
		['inc/Blocks', 'dirname( __DIR__, 2 )'],
		['inc/Modules/Blocks', 'dirname( __DIR__, 3 )'],
		['./inc/Modules/../Blocks/', 'dirname( __DIR__, 2 )'],
	])('resolves the project root depth for %s', (directory, expected) => {
		expect(applyTransform(directory, 'php-project-root')).toBe(expected);
	});

	it('json-escape round-trips quotes, backslashes and control characters', () => {
		const value = '"quoted"\\path\n\t\r\u0000';
		expect(JSON.parse(`"${applyTransform(value, 'json-escape')}"`)).toBe(
			value
		);
	});

	it('pascal-case from kebab', () => {
		expect(applyTransform('qm-export', 'pascal-case')).toBe('QmExport');
	});

	it('pascal-case from snake', () => {
		expect(applyTransform('foo_bar_baz', 'pascal-case')).toBe('FooBarBaz');
	});

	it('kebab-case from PascalCase', () => {
		expect(applyTransform('QmExport', 'kebab-case')).toBe('qm-export');
	});

	it('snake-case from kebab', () => {
		expect(applyTransform('qm-export', 'snake-case')).toBe('qm_export');
	});

	it('upper-snake-case from kebab', () => {
		expect(applyTransform('wporg-username', 'upper-snake-case')).toBe(
			'WPORG_USERNAME'
		);
	});

	it('json-escape doubles backslashes', () => {
		expect(applyTransform('Acme\\Blog', 'json-escape')).toBe(
			'Acme\\\\Blog'
		);
		expect(applyTransform('NoBackslash', 'json-escape')).toBe(
			'NoBackslash'
		);
	});

	it('shell-escape leaves safe values bare and single-quotes the rest', () => {
		expect(applyTransform('wp-content/plugins/x', 'shell-escape')).toBe(
			'wp-content/plugins/x'
		);
		expect(applyTransform('.', 'shell-escape')).toBe('.');
		expect(applyTransform('my plugin', 'shell-escape')).toBe("'my plugin'");
		expect(applyTransform("it's", 'shell-escape')).toBe("'it'\\''s'");
		expect(applyTransform('', 'shell-escape')).toBe("''");
	});

	it.each([
		['inc/, acme.php', "'inc/', 'acme.php'"],
		['inc,,', "'inc'"],
		['[legacy], a: b', "'[legacy]', 'a: b'"],
		["it's", "'it''s'"],
		[',', ''],
	])('neon-list quotes each value in %j', (value, expected) => {
		expect(applyTransform(value, 'neon-list')).toBe(expected);
	});

	it('returns value unchanged when no transform', () => {
		expect(applyTransform('Foo', undefined)).toBe('Foo');
	});

	it('returns value unchanged for unknown transform', () => {
		expect(applyTransform('Foo', 'unknown')).toBe('Foo');
	});
});
