/**
 * Lab Core Web Vitals collection under headless Chromium.
 *
 * Takes the consumer-installed `puppeteer` module and an already-launched
 * browser as PARAMETERS rather than requiring them itself — this is what
 * keeps the module unit-testable with a hand-built fake browser/page and no
 * `jest.mock`. `run.js` is the only place that resolves the real module.
 *
 * LCP and CLS never "finalize" on a headless page with no user input, so the
 * web-vitals listeners are registered with `reportAllChanges: true` and we
 * harvest the latest reported candidate after a settle delay instead of
 * waiting for a finalization event that never arrives. INP requires a user
 * interaction, so it is `null` unless the `click` option names elements to click.
 */

'use strict';

const { RunnerError } = require('./errors');
const { METRIC_NAMES } = require('./normalize');

/** Most elements the `click` option clicks per load. */
const MAX_CLICKS = 5;

/** Page expression for the attribution the report always carries. */
const BASIC_ATTRIBUTION = `{
	target: (metric.attribution && metric.attribution.target) || null,
	largestShiftTarget: (metric.attribution && metric.attribution.largestShiftTarget) || null,
	interactionTarget: (metric.attribution && metric.attribution.interactionTarget) || null,
}`;

/**
 * Page expression for the attribution of a run with `click` or `details`: every
 * string and number web-vitals gives, plus where the largest shift moved its
 * element. Also keeps the attributed element on `window.__wpToolingElements`,
 * keyed by metric name.
 */
const DETAILED_ATTRIBUTION = `(function (attribution, entries) {
	var details = {};
	Object.keys(attribution).forEach(function (key) {
		if (['string', 'number'].includes(typeof attribution[key])) {
			details[key] = attribution[key];
		}
	});
	var rect = function (r) {
		return { x: r.x, y: r.y, width: r.width, height: r.height };
	};
	var shift = attribution.largestShiftSource;
	if (shift) {
		details.largestShiftSourceCount = attribution.largestShiftEntry.sources.length;
		details.largestShiftPreviousRect = rect(shift.previousRect);
		details.largestShiftCurrentRect = rect(shift.currentRect);
	}
	var event = entries.find(function (entry) { return entry.target; });
	var node = (attribution.lcpEntry && attribution.lcpEntry.element) || (shift && shift.node) || (event && event.target);
	// An entry has no target once the page removes the node, as a button that replaces its own label does.
	if (metric.name === 'INP' && !node) {
		var selector = function (el) {
			var part = el.id ? '#' + el.id : [el.localName].concat(Array.from(el.classList)).join('.');
			return el.id || !el.parentElement ? part : selector(el.parentElement) + '>' + part;
		};
		node = window.__wpToolingPressed.find(function (el) { return el.isConnected; });
		details.interactionTarget = details.interactionTarget || selector(node);
	}
	window.__wpToolingElements = window.__wpToolingElements || {};
	window.__wpToolingElements[metric.name] = node && node.nodeType === 1 ? node : null;
	return details;
})(metric.attribution || {}, metric.entries)`;

/**
 * Registers web-vitals attribution listeners and stashes the latest reading
 * for each metric on `window.__wpToolingVitals`, keyed by metric name.
 * Injected via `page.evaluateOnNewDocument` immediately after the web-vitals
 * attribution IIFE source, so `webVitals` is already a global when this runs.
 *
 * @param {string} attribution Page expression for the metric's attribution.
 * @return {string} The script.
 */
const registerSnippet = (attribution) => `
window.__wpToolingVitals = {};
(function () {
	var store = function (metric) {
		window.__wpToolingVitals[metric.name] = {
			value: metric.value,
			rating: metric.rating,
			attribution: ${attribution},
		};
	};
	var opts = { reportAllChanges: true };
	webVitals.onLCP(store, opts);
	webVitals.onCLS(store, opts);
	webVitals.onINP(store, opts);
	webVitals.onFCP(store, opts);
	webVitals.onTTFB(store, opts);
})();
`;

/**
 * Launch a headless browser via the consumer-installed puppeteer module.
 *
 * @param {Object}   puppeteer            Consumer-installed `puppeteer` module.
 * @param {Object}   [options]
 * @param {string[]} [options.chromeArgs] Extra Chrome launch args.
 * @return {Promise<Object>} A puppeteer `Browser` instance.
 * @throws {RunnerError} `EBINFAIL` when the browser fails to launch.
 */
async function launchBrowser(puppeteer, options = {}) {
	try {
		return await puppeteer.launch({
			headless: true,
			args: options.chromeArgs || [],
		});
	} catch (err) {
		const detail = (err && err.message ? err.message : '').toString();
		throw new RunnerError(
			'EBINFAIL',
			`headless Chromium failed to launch: ${detail}`,
			{ detail }
		);
	}
}

/**
 * Whether a click at the element's centre lands on it. Runs in the page.
 *
 * @param {Object} element The DOM element.
 * @return {boolean} False when it is hidden, off the page or covered.
 */
function isClickable(element) {
	element.scrollIntoView({ block: 'center', behavior: 'instant' });
	const box = element.getBoundingClientRect();
	return element.contains(
		document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
	);
}

/**
 * Click the first clickable matches of a selector, one at a time, and read INP.
 *
 * @param {Object} page     Puppeteer `Page` instance.
 * @param {string} selector CSS selector.
 * @return {Promise<Object|undefined>} The stashed INP reading, or undefined when nothing was clicked.
 *   Rejects when a click navigates away or fails.
 */
async function clickForInp(page, selector) {
	page.on('dialog', (dialog) => dialog.dismiss());
	// Without this, a click that opens a tab hides the page, and a hidden page draws no frames.
	await page.emulateFocusedPage(true);
	const vitals = await page.evaluateHandle(() => {
		// Chrome times an interaction once a frame is drawn, and an idle headless page draws none.
		document.documentElement.animate(
			{ outline: ['1px solid #fff', '1px solid #eee'] },
			{ duration: 1000, iterations: Infinity }
		);
		// Chrome gives a pointerdown entry no target unless something listens for the event.
		window.addEventListener(
			'pointerdown',
			(event) => {
				window.__wpToolingPressed = event.composedPath();
			},
			true
		);
		return window.__wpToolingVitals;
	});

	let clicks = 0;
	for (const match of await page.$$(selector)) {
		if (!(await match.evaluate(isClickable))) {
			continue;
		}
		await match.click();
		// Time for that frame, then for web-vitals to report it.
		await page.evaluate(
			() =>
				new Promise((resolve) => {
					window.requestAnimationFrame(() =>
						window.requestAnimationFrame(() =>
							setTimeout(resolve, 100)
						)
					);
				})
		);
		if (++clicks === MAX_CLICKS) {
			break;
		}
	}
	return vitals.evaluate(({ INP }) => INP);
}

/**
 * Collect lab Core Web Vitals for one URL under an already-launched browser.
 *
 * @param {Object}                        browser                   Puppeteer `Browser` or `BrowserContext` instance.
 * @param {string}                        scriptSource              The web-vitals attribution IIFE source.
 * @param {string}                        url                       Target URL.
 * @param {Object}                        [options]
 * @param {number}                        [options.settleMs=3000]   Time to wait after load before harvesting.
 * @param {number}                        [options.timeoutMs=30000] Navigation timeout.
 * @param {number}                        [options.cpuSlowdown=1]   CPU slowdown factor.
 * @param {Object}                        [options.viewport]        Viewport to set, or null for Puppeteer's own.
 * @param {string}                        [options.click]           Selector of the elements to click for INP.
 * @param {boolean}                       [options.details]         Whether to collect the full attribution.
 * @param {(elements: Object) => unknown} [options.evaluate]        Function to run in the page last; needs `details`.
 * @return {Promise<{metrics: Object, attribution: Object, details: Object, evaluated: unknown, notes: string[]}>}
 *   Collected metrics + attribution, web-vitals' own attribution per metric, and `evaluate`'s result.
 *   Rejects when the page fails to load (the caller records this as a per-URL scan error);
 *   a navigation failure specifically rejects with a `RunnerError` coded `ENAVFAIL`.
 */
async function collectVitals(browser, scriptSource, url, options = {}) {
	const settleMs = options.settleMs ?? 3000;
	const timeoutMs = options.timeoutMs ?? 30000;
	const { cpuSlowdown = 1, viewport, click, details, evaluate } = options;
	const attribution =
		click || details ? DETAILED_ATTRIBUTION : BASIC_ATTRIBUTION;

	const page = await browser.newPage();
	try {
		if (viewport) {
			await page.setViewport(viewport);
		}
		if (cpuSlowdown > 1) {
			await page.emulateCPUThrottling(cpuSlowdown);
		}
		await page.evaluateOnNewDocument(
			`${scriptSource}\n${registerSnippet(attribution)}`
		);
		try {
			await page.goto(url, {
				waitUntil: 'networkidle2',
				timeout: timeoutMs,
			});
		} catch (err) {
			const detail = (err && err.message ? err.message : '').toString();
			throw new RunnerError('ENAVFAIL', `navigation failed: ${detail}`, {
				detail,
			});
		}
		await new Promise((resolve) => {
			setTimeout(resolve, settleMs);
		});
		const raw = (await page.evaluate(() => window.__wpToolingVitals)) || {};

		const notes = [];
		// Taken before the clicks, so the LCP and CLS elements belong to the harvested metrics.
		const elements =
			evaluate &&
			(await page.evaluateHandle(() => {
				const { LCP = null, CLS = null } =
					window.__wpToolingElements || {};
				return { LCP, CLS, INP: null };
			}));
		if (click) {
			try {
				raw.INP = await clickForInp(page, click);
			} catch (err) {
				raw.INP = null;
				notes.push(
					`INP: not measured, a click left the page or failed — ${err.message}`
				);
			}
		}
		let evaluated = null;
		if (evaluate) {
			try {
				await elements.evaluate((found) => {
					found.INP = window.__wpToolingElements?.INP || null;
				});
				evaluated = (await page.evaluate(evaluate, elements)) ?? null;
			} catch (err) {
				notes.push(`evaluate: failed — ${err.message}`);
			}
		}
		return { ...buildResult(raw), evaluated, notes };
	} finally {
		await page.close();
	}
}

/**
 * Shape the raw harvested vitals into `{ metrics, attribution, details }`.
 *
 * @param {Object} raw Harvested `window.__wpToolingVitals`.
 * @return {{metrics: Object, attribution: Object, details: Object}} Shaped result.
 */
function buildResult(raw) {
	const metrics = {};
	for (const name of METRIC_NAMES) {
		const metric = raw[name];
		metrics[name] =
			metric && typeof metric.value === 'number'
				? { value: metric.value, rating: metric.rating || null }
				: null;
	}

	const lcpAttr = (raw.LCP && raw.LCP.attribution) || {};
	const clsAttr = (raw.CLS && raw.CLS.attribution) || {};
	const inpAttr = (raw.INP && raw.INP.attribution) || {};

	return {
		metrics,
		attribution: {
			lcpElement: lcpAttr.target || null,
			clsSources: clsAttr.largestShiftTarget
				? [clsAttr.largestShiftTarget]
				: [],
			inpTarget: inpAttr.interactionTarget || null,
		},
		details: Object.fromEntries(
			METRIC_NAMES.map((name) => [name, raw[name]?.attribution || {}])
		),
	};
}

module.exports = {
	launchBrowser,
	collectVitals,
	buildResult,
};
