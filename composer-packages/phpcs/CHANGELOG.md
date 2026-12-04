# Changelog

All notable changes to `rtcamp/wp-phpcs` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Entries for releases after 1.0.1 are written by [release-please](https://github.com/googleapis/release-please) from the titles of the pull requests merged to `main`. Don't edit this file by hand.

## [2.0.0] - 2026-12-04

### Changed

- **Breaking:** require `phpcompatibility/phpcompatibility-wp` `^3.0.0-alpha` (PHPCompatibility 10). It flags PHP 8.4 deprecations such as implicitly nullable parameters, and configs that name a renamed PHPCompatibility sniff stop running. Projects need `"minimum-stability": "alpha"` (or `"dev"`) with `"prefer-stable": true` to install it.

## [1.0.1] - 2026-10-01

### Added

- `homepage`, `authors` and `support` metadata in `composer.json`, so the Packagist
  page links to the monorepo for issues and source (the mirror repository is a
  read-only split).

### Changed

- README: a header with the license, PHP and tool-version badges, and a note that the
  mirror repository is read-only and issues and pull requests go to rtCamp/wp-tooling.

## [1.0.0] - 2026-07-30

### Added

- `rtCampWP-Basic` standard — WPCS (`WordPress-Extra`) + `WordPress-VIP-Go` +
  `WordPress-Docs` + `PHPCompatibilityWP`, with modern idioms (`[]`, `?:`) allowed and
  one-blank-line function spacing. At parity with the rtCamp plugin and theme skeletons.
- `rtCampWP` standard — the full strict superset: `rtCampWP-Basic` plus short-array
  enforcement and the Slevomat strict-typing, code-quality and doc-block sniffs.
- `phpcs.xml.dist.example` — a commented consumer template.
