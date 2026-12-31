/**
 * A fake `puppeteer` for driving `runPerf()` without a browser. Each page runs
 * the script perf injects against a stand-in `webVitals`, then reports the
 * metrics its load was given.
 */

'use strict';

const vm = require('vm');

/**
 * Build a fake page for one load.
 *
 * @param {Object}   load             What this load does.
 * @param {Object}   [load.metrics]   web-vitals metrics reported once the page loads, keyed by name.
 * @param {string}   [load.gotoError] Makes the navigation fail with this message.
 * @param {Object[]} [load.matches]   Elements the `click` selector finds: `{ name, covered, navigates, path, reports }`,
 *                                    where `path` is what the click lands on, innermost first, and
 *                                    `reports` is the metrics web-vitals reports after it.
 * @param {Array[]}  calls            Call log to append to.
 * @return {Object} The fake page.
 */
function fakePage(load, calls) {
	const matches = load.matches || [];
	let script = '';
	let listeners;
	let pressed;
	let currentDocument;

	const report = (metrics = {}) => {
		for (const [name, metric] of Object.entries(metrics)) {
			listeners[name]({
				name,
				entries: [],
				attribution: {},
				...metric,
			});
		}
	};
	const openDocument = () => {
		listeners = {};
		const webVitals = {};
		for (const name of ['LCP', 'CLS', 'INP', 'FCP', 'TTFB']) {
			webVitals[`on${name}`] = (callback) => {
				listeners[name] = callback;
			};
		}
		currentDocument = {
			documentElement: { animate: () => {} },
			elementFromPoint: (x) => {
				const match = matches[Math.floor(x / 10)];
				return match.covered ? { name: 'overlay' } : match;
			},
		};
		global.window = {
			addEventListener: (type, listener) => {
				pressed = listener;
			},
			requestAnimationFrame: (callback) => setTimeout(callback, 0),
		};
		global.document = currentDocument;
		vm.runInNewContext(script, { window: global.window, webVitals });
	};

	const run = async (fn, args) => {
		const values = args.map((arg) => {
			if (!arg || !arg.fakeHandle) {
				return arg;
			}
			if (arg.document !== currentDocument) {
				throw new Error('the element belongs to another document');
			}
			return arg.value;
		});
		return fn(...values);
	};
	const evaluate = async (fn, ...args) => {
		calls.push(['page.evaluate']);
		const result = await run(fn, args);
		return result === undefined
			? undefined
			: JSON.parse(JSON.stringify(result));
	};
	const handleFor = (value) => {
		const handle = {
			fakeHandle: true,
			value,
			document: currentDocument,
			evaluate: (fn, ...args) => evaluate(fn, handle, ...args),
		};
		return handle;
	};

	matches.forEach((match, index) => {
		match.scrollIntoView = () => {};
		match.contains = (other) => other === match;
		match.getBoundingClientRect = () => ({
			x: index * 10,
			y: 0,
			width: 10,
			height: 10,
		});
	});

	return {
		on: () => {},
		setViewport: async (viewport) => {
			calls.push(['page.setViewport', viewport]);
		},
		emulateCPUThrottling: async (factor) => {
			calls.push(['page.emulateCPUThrottling', factor]);
		},
		emulateFocusedPage: async () => {},
		evaluateOnNewDocument: async (source) => {
			calls.push(['page.evaluateOnNewDocument', source]);
			script = source;
		},
		goto: async (url, options) => {
			calls.push(['page.goto', url, options]);
			if (load.gotoError) {
				throw new Error(load.gotoError);
			}
			openDocument();
			report(load.metrics);
		},
		evaluate,
		evaluateHandle: async (fn, ...args) => handleFor(await run(fn, args)),
		$$: async () =>
			matches.map((match) =>
				Object.assign(handleFor(match), {
					click: async () => {
						calls.push(['click', match.name]);
						pressed({ composedPath: () => match.path });
						if (match.navigates) {
							openDocument();
						}
						report(match.reports);
					},
				})
			),
		close: async () => {
			calls.push(['page.close']);
			delete global.window;
			delete global.document;
		},
	};
}

/**
 * Build a fake `puppeteer` module.
 *
 * @param {Object[]} loads One entry per page load, in order (see `fakePage`).
 * @param {Array[]}  calls Call log to append to.
 * @return {Object} The fake module.
 */
function fakePuppeteer(loads, calls) {
	const queue = [...loads];
	const newPage = (owner) => async () => {
		calls.push([`${owner}.newPage`]);
		return fakePage(queue.shift(), calls);
	};
	return {
		launch: async (options) => {
			calls.push(['launch', options]);
			return {
				newPage: newPage('browser'),
				createBrowserContext: async () => {
					calls.push(['browser.createBrowserContext']);
					return {
						newPage: newPage('context'),
						close: async () => {
							calls.push(['context.close']);
						},
					};
				},
				version: async () => 'Chrome/158.0.8127.88',
				close: async () => {
					calls.push(['browser.close']);
				},
			};
		},
	};
}

module.exports = { fakePuppeteer };
