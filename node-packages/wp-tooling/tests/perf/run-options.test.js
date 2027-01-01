'use strict';

jest.mock('../../src/perf/resolve-module');

const path = require('path');
const resolveModule = require('../../src/perf/resolve-module');
const { runPerf } = require('../../src/perf/run');
const { fakePuppeteer } = require('./fake-puppeteer');

const URL = 'http://localhost:8888/';

/**
 * Run perf on one URL whose loads are given, with only the browser layer on.
 *
 * @param {Object[]} loads     What each load does (see `fakePuppeteer`).
 * @param {Object}   webVitals `webVitals` config section.
 * @param {Object}   [options] Other `runPerf` options.
 * @return {Promise<{report: Object, result: Object, calls: Array[]}>} The report, its only result, and the browser calls.
 */
async function run(loads, webVitals, options = {}) {
	const calls = [];
	resolveModule.requirePuppeteer.mockReturnValue(fakePuppeteer(loads, calls));
	resolveModule.resolveModuleFile.mockReturnValue(
		path.join(__dirname, 'fixtures', 'web-vitals.empty.js')
	);
	const report = await runPerf({
		urls: [URL],
		config: {
			webVitals: { settleMs: 0, ...webVitals },
			lighthouse: { enabled: false },
		},
		...options,
	});
	return { report, result: report.results[0], calls };
}

/**
 * A load that reports one LCP value, attributed to an element named after it.
 *
 * @param {number} value  LCP in ms.
 * @param {string} rating web-vitals rating.
 * @return {Object} The load.
 */
const lcpLoad = (value, rating = 'good') => ({
	metrics: {
		LCP: { value, rating, attribution: { target: `#lcp-${value}` } },
	},
});

const named = (calls, name) => calls.filter(([call]) => call === name);

describe('a run with none of these options', () => {
	test('loads the URL once in the browser itself and clicks nothing', async () => {
		const { calls } = await run([{ ...lcpLoad(1), matches: [{}] }], {});
		expect(calls.map(([call]) => call)).toEqual([
			'launch',
			'browser.newPage',
			'page.evaluateOnNewDocument',
			'page.goto',
			'page.evaluate',
			'page.close',
			'browser.close',
		]);
	});

	test('adds nothing to the report', async () => {
		const { report, result } = await run([lcpLoad(1)], {});
		expect(report).not.toHaveProperty('conditions');
		expect(result).not.toHaveProperty('median');
		expect(result).not.toHaveProperty('runs');
	});
});

describe('webVitals.runs', () => {
	test('each metric reports its own median load: value, rating and attribution together', async () => {
		const load = (lcp, cls) => ({
			metrics: {
				LCP: {
					value: lcp,
					rating: lcp > 2500 ? 'needs-improvement' : 'good',
					attribution: { target: `#lcp-${lcp}` },
				},
				CLS: {
					value: cls,
					rating: cls > 0.1 ? 'needs-improvement' : 'good',
					attribution: { largestShiftTarget: `#shift-${cls}` },
				},
			},
		});
		const { result } = await run(
			[load(3000, 0), load(1000, 0.2), load(2600, 0.05)],
			{ runs: 3, details: true }
		);

		expect(result.metrics.LCP).toEqual({
			value: 2600,
			rating: 'needs-improvement',
		});
		expect(result.metrics.CLS).toEqual({ value: 0.05, rating: 'good' });
		expect(result.attribution.lcpElement).toBe('#lcp-2600');
		expect(result.attribution.clsSources).toEqual(['#shift-0.05']);
		expect(result.median).toEqual({
			LCP: 2,
			CLS: 2,
			INP: null,
			FCP: null,
			TTFB: null,
		});
	});

	test('sorts by number, not by text', async () => {
		const { result } = await run(
			[900, 1000, 20].map((v) => lcpLoad(v)),
			{ runs: 3 }
		);
		expect(result.metrics.LCP.value).toBe(900);
	});

	test('an even count takes the lower middle, never an average', async () => {
		const { result } = await run(
			[400, 100, 300, 200].map((v) => lcpLoad(v)),
			{ runs: 4, details: true }
		);
		expect(result.metrics.LCP.value).toBe(200);
		expect(result.median.LCP).toBe(3);
	});

	test('a tie goes to the earliest load with that value', async () => {
		const { result } = await run(
			[500, 300, 300, 300, 100].map((v) => lcpLoad(v)),
			{ runs: 5, details: true }
		);
		expect(result.median.LCP).toBe(1);
	});

	test('loads without a value are left out of the median', async () => {
		const { result } = await run(
			[{}, lcpLoad(300), {}, lcpLoad(100), lcpLoad(200)],
			{ runs: 5, details: true }
		);
		expect(result.median.LCP).toBe(4);
		expect(result.metrics.LCP.value).toBe(200);
		expect(result.runs.map((load) => load.metrics.LCP?.value)).toEqual([
			undefined,
			300,
			undefined,
			100,
			200,
		]);
	});

	test('every load gets its own profile, closed before the next one opens', async () => {
		const { calls } = await run([lcpLoad(1), lcpLoad(2)], { runs: 2 });
		const profiles = calls
			.map(([call]) => call)
			.filter((call) => /Context|context|newPage/.test(call));
		expect(profiles).toEqual([
			'browser.createBrowserContext',
			'context.newPage',
			'context.close',
			'browser.createBrowserContext',
			'context.newPage',
			'context.close',
		]);
	});

	test('one load that cannot navigate fails the URL', async () => {
		const { report, result, calls } = await run(
			[lcpLoad(1), { gotoError: 'net::ERR_ABORTED' }, lcpLoad(3)],
			{ runs: 3, details: true }
		);
		expect(result.scanError).toContain('net::ERR_ABORTED');
		expect(result.metrics.LCP).toBeNull();
		expect(result.runs).toEqual([]);
		expect(result.median.LCP).toBeNull();
		expect(report.summary.failedUrls).toBe(1);
		expect(named(calls, 'context.close')).toHaveLength(2);
	});
});

describe('webVitals.cpuSlowdown and webVitals.viewport', () => {
	test('are applied before the page is opened', async () => {
		const viewport = { width: 1350, height: 940 };
		const { calls } = await run([lcpLoad(1)], { cpuSlowdown: 4, viewport });
		const goto = calls.findIndex(([call]) => call === 'page.goto');
		expect(calls.slice(0, goto)).toEqual(
			expect.arrayContaining([
				['page.emulateCPUThrottling', 4],
				['page.setViewport', viewport],
			])
		);
	});
});

describe('webVitals.click', () => {
	const inp = (value, target) => ({
		INP: {
			value,
			rating: value > 200 ? 'needs-improvement' : 'good',
			attribution: { interactionTarget: target },
			entries: [{ target: { nodeType: 1 } }],
		},
	});

	test('gives INP a value, a target, a rating that counts, and an assessment line', async () => {
		const { report, result } = await run(
			[
				{
					...lcpLoad(1000),
					matches: [
						{ name: 'menu', reports: inp(48, '#menu') },
						{ name: 'search', reports: inp(320, '#search') },
					],
				},
			],
			{ click: 'button' }
		);
		expect(result.metrics.INP).toEqual({
			value: 320,
			rating: 'needs-improvement',
		});
		expect(result.attribution.inpTarget).toBe('#search');
		expect(result.assessment).toContain(
			'INP 320ms — needs-improvement (good ≤ 200ms, poor > 500ms)'
		);
		expect(result.assessment.join()).not.toContain('not measurable');
		expect(report.summary.worst.metric).toBe('INP');
	});

	test('names the control when the click removes the node it landed on', async () => {
		const node = (localName, props) => ({
			nodeType: 1,
			localName,
			id: '',
			classList: [],
			isConnected: true,
			...props,
		});
		const nav = node('nav', { id: 'site' });
		const button = node('button', {
			classList: ['menu', 'open'],
			parentElement: nav,
		});
		const icon = node('span', { isConnected: false });
		const { result } = await run(
			[
				{
					matches: [
						{
							name: 'menu',
							path: [icon, button, nav],
							reports: {
								INP: { value: 48, entries: [{ target: null }] },
							},
						},
					],
				},
			],
			{ click: 'button', details: true },
			{ evaluate: ({ INP }) => INP.localName }
		);
		expect(result.attribution.inpTarget).toBe('#site>button.menu.open');
		expect(result.runs[0].evaluated).toBe('button');
	});

	test('clicks at most five matches and skips covered ones', async () => {
		const matches = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => ({
			name,
			covered: name === 'b',
		}));
		const { calls } = await run([{ ...lcpLoad(1000), matches }], {
			click: 'button',
		});
		expect(named(calls, 'click').map(([, name]) => name)).toEqual([
			'a',
			'c',
			'd',
			'e',
			'f',
		]);
	});

	test('with nothing to click, INP is null and the other metrics stand', async () => {
		const { result } = await run([lcpLoad(1000)], { click: 'button' });
		expect(result.metrics.INP).toBeNull();
		expect(result.metrics.LCP.value).toBe(1000);
		expect(result.notes).toEqual([]);
	});

	test('LCP and CLS are read before the clicks change them', async () => {
		const { result } = await run(
			[
				{
					...lcpLoad(1000),
					matches: [
						{
							name: 'menu',
							reports: {
								...lcpLoad(9000).metrics,
								...inp(48, '#menu'),
							},
						},
					],
				},
			],
			{ click: 'button' }
		);
		expect(result.metrics.LCP.value).toBe(1000);
		expect(result.metrics.INP.value).toBe(48);
	});

	test('a click that navigates leaves INP null with a note, clicks nothing on the next page, and keeps the rest', async () => {
		const { report, result, calls } = await run(
			[
				{
					...lcpLoad(1000),
					matches: [
						{ name: 'menu', reports: inp(48, '#menu') },
						{ name: 'link', navigates: true },
						{ name: 'search', reports: inp(320, '#search') },
					],
				},
			],
			{ click: 'button', details: true },
			{ evaluate: () => 'ran on the next page' }
		);
		expect(result.metrics.INP).toBeNull();
		expect(result.metrics.LCP.value).toBe(1000);
		expect(result.notes).toEqual([
			expect.stringMatching(/^INP: not measured/),
			expect.stringMatching(/^evaluate: failed/),
		]);
		expect(result.assessment).toContain('INP: no click gave it a value');
		expect(result.runs[0].evaluated).toBeNull();
		expect(named(calls, 'click').map(([, name]) => name)).toEqual([
			'menu',
			'link',
		]);
		expect(report.summary.failedUrls).toBe(0);
	});
});

describe('webVitals.details', () => {
	test('reports the conditions the run was measured under', async () => {
		const viewport = { width: 1350, height: 940 };
		const { report } = await run([lcpLoad(1), lcpLoad(2)], {
			details: true,
			runs: 2,
			cpuSlowdown: 4,
			viewport,
		});
		expect(report.conditions).toEqual({
			browser: 'Chrome/158.0.8127.88',
			viewport,
			cpuSlowdown: 4,
			runs: 2,
		});
	});

	test("keeps every string and number of web-vitals' attribution, and where the largest shift moved its element", async () => {
		const rect = (y) => ({ x: 8, y, width: 100, height: 20, top: y });
		const { result } = await run(
			[
				{
					metrics: {
						TTFB: {
							value: 63,
							rating: 'good',
							attribution: {
								waitingDuration: 0,
								requestDuration: 63,
								navigationEntry: { name: URL },
							},
						},
						CLS: {
							value: 0.055,
							rating: 'good',
							attribution: {
								largestShiftTarget: 'body>p',
								largestShiftValue: 0.055,
								loadState: 'complete',
								largestShiftEntry: { sources: [{}, {}] },
								largestShiftSource: {
									node: null,
									previousRect: rect(80),
									currentRect: rect(200),
								},
							},
						},
					},
				},
			],
			{ details: true }
		);
		expect(result.runs[0].attribution).toEqual({
			LCP: {},
			CLS: {
				largestShiftTarget: 'body>p',
				largestShiftValue: 0.055,
				loadState: 'complete',
				largestShiftSourceCount: 2,
				largestShiftPreviousRect: {
					x: 8,
					y: 80,
					width: 100,
					height: 20,
				},
				largestShiftCurrentRect: {
					x: 8,
					y: 200,
					width: 100,
					height: 20,
				},
			},
			INP: {},
			FCP: {},
			TTFB: { waitingDuration: 0, requestDuration: 63 },
		});
		expect(result.runs[0].metrics.TTFB).toEqual({
			value: 63,
			rating: 'good',
		});
		expect(result.attribution.clsSources).toEqual(['body>p']);
	});
});

describe('the evaluate option', () => {
	const element = (id) => ({ nodeType: 1, id });
	const load = (id) => ({
		metrics: {
			LCP: {
				value: 1,
				attribution: { lcpEntry: { element: element(id) } },
			},
		},
		matches: [
			{
				name: 'menu',
				reports: {
					INP: {
						value: 48,
						entries: [
							{ target: null },
							{ target: element('menu') },
						],
					},
				},
			},
		],
	});

	test('gets the attributed elements of each load, and its promise is awaited', async () => {
		const { result } = await run(
			[load('hero'), load('banner')],
			{ runs: 2, details: true, click: 'button' },
			{
				evaluate: async ({ LCP, CLS, INP }) => ({
					lcp: LCP.id,
					cls: CLS,
					inp: INP.id,
				}),
			}
		);
		expect(result.runs.map((r) => r.evaluated)).toEqual([
			{ lcp: 'hero', cls: null, inp: 'menu' },
			{ lcp: 'banner', cls: null, inp: 'menu' },
		]);
	});

	test('when it throws, evaluated is null, one note says why, and the metrics stand', async () => {
		const { result } = await run(
			[load('hero'), load('hero')],
			{ runs: 2, details: true },
			{
				evaluate: () => {
					throw new Error('no such image');
				},
			}
		);
		expect(result.runs.map((r) => r.evaluated)).toEqual([null, null]);
		expect(result.notes).toEqual([
			expect.stringContaining('no such image'),
		]);
		expect(result.metrics.LCP.value).toBe(1);
	});

	test('without details it is rejected before a browser starts', async () => {
		const calls = [];
		resolveModule.requirePuppeteer.mockReturnValue(
			fakePuppeteer([], calls)
		);
		await expect(
			runPerf({ urls: [URL], config: {}, evaluate: () => 1 })
		).rejects.toMatchObject({
			code: 'EBADCONFIG',
			message: expect.stringContaining('webVitals.details'),
		});
		expect(calls).toEqual([]);
	});
});
