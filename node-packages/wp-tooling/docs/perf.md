# Performance runs

`wp-tooling perf` measures lab Core Web Vitals under headless Chromium, runs Lighthouse, and can profile the server-side render over WP-CLI. `wp-tooling add setup/perf` writes a starting config and installs `puppeteer`, `web-vitals` and `lighthouse`.

## Config

Settings live in `.perfrc.json` in the project root, or in the file passed with `--config`. Every key is optional.

```json
{
	"urls": ["http://localhost:8888/"],
	"webVitals": {
		"runs": 5,
		"cpuSlowdown": 4,
		"viewport": { "width": 1350, "height": 940 },
		"click": "button[aria-expanded]",
		"details": true
	},
	"lighthouse": { "enabled": false }
}
```

`urls` lists the pages to measure. `--url` replaces the whole list.

### `webVitals`

| Key | Default | Meaning |
| --- | --- | --- |
| `settleMs` | `3000` | Time to wait after the page loads before the metrics are read. |
| `timeoutMs` | `30000` | Navigation timeout. |
| `chromeArgs` | `["--no-sandbox"]` | Chromium launch arguments. |
| `runs` | `1` | Loads per URL. Above 1, each load gets a fresh browser profile and each metric reports its median. |
| `cpuSlowdown` | `1` | CPU slowdown factor, 1 or more. |
| `viewport` | `null` | Screen size as `{ "width", "height" }`, or `null` for Puppeteer's default. |
| `click` | `""` | CSS selector of controls to click, which gives INP a value. |
| `details` | `false` | Adds the conditions, every load and its full attribution to the report. |

**Median.** The middle value, or the lower middle of an even count, so it is always a value that was measured. The metric's rating and attribution come from the same load. Loads that have no value for a metric are left out of its median. If one load can't open the page, the URL fails.

**Clicks.** After the other metrics are read, `perf` clicks up to five matches one at a time and skips any that are hidden or covered. Dialogs are dismissed. If a click removes the element it landed on, INP names the closest one that is left. Pick controls that stay on the page: if a click navigates away, INP is `null` for that load and the result gets a note.

### `lighthouse`

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Whether Lighthouse runs. |
| `categories` | `["performance"]` | Lighthouse categories to score. |
| `topAudits` | `5` | Most failing audits to list. |

### `server`

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` | Whether to profile the server-side render. |
| `command` | wp-env's `cli` container | Command that runs WP-CLI, as an array. |
| `shim` | `"server-profile.php"` | Profiling script, as WP-CLI sees its path. |
| `top` | `15` | Most functions to list. |

### `thresholds`

| Key | Default | Meaning |
| --- | --- | --- |
| `cwv` | `"poor"` | Lowest rating that counts as an issue: `"poor"`, `"needs-improvement"` or `"never"`. |
| `lighthousePerformance` | `0.5` | A Lighthouse performance score below this counts as an issue. |

## The `details` report

`"details": true` adds `conditions` to the report:

```json
{ "browser": "Chrome/158.0.8127.88", "viewport": { "width": 1350, "height": 940 }, "cpuSlowdown": 4, "runs": 5 }
```

Each result also gets:

- `runs`: one entry per load, with its `metrics`, its `attribution` and `evaluated` (see below). `attribution` holds every string and number that web-vitals attributes to each metric, under web-vitals' own names. CLS adds `largestShiftSourceCount`, `largestShiftPreviousRect` and `largestShiftCurrentRect`.
- `median`: for each metric, the index in `runs` that the reported value comes from, or `null`.

A URL that couldn't be opened has an empty `runs`.

## Library

```js
const { runPerf } = require('@rtcamp/wp-tooling/perf');

const report = await runPerf({
	urls: ['http://localhost:8888/'],
	config: { webVitals: { runs: 5, details: true }, lighthouse: { enabled: false } },
	evaluate: ({ LCP }) => LCP && { tag: LCP.tagName, lazy: LCP.loading === 'lazy' },
});
```

`cwd`, `configPath` and `urls` match the project root, `--config` and `--url`. Two options are only available here:

- `config`: a config object to use instead of a config file. It takes the same keys and is validated the same way.
- `evaluate`: a function that runs in the page at the end of each load. It receives `{ LCP, CLS, INP }`, the elements web-vitals attributed (or `null`), and returns JSON-safe data or a promise of it. The function can't use variables from outside itself. The result is `runs[i].evaluated`, so `details` must be on. If it throws, `evaluated` is `null` and the result gets a note.
