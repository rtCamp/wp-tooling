<h1 align="center">wp-phpcs</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--2.0--or--later-blue.svg" alt="License: GPL-2.0-or-later"></a>
  <img src="https://img.shields.io/badge/PHP-8.2%2B-777bb4.svg" alt="PHP 8.2+">
  <img src="https://img.shields.io/badge/PHP__CodeSniffer-3.x-orange.svg" alt="PHP_CodeSniffer 3.x">
</p>

<p align="center">
  rtCamp's PHP_CodeSniffer standards for WordPress projects (<code>rtcamp/wp-phpcs</code>): <code>rtCampWP-Basic</code> and the stricter <code>rtCampWP</code>.
</p>

---

> **Developed in [rtCamp/wp-tooling](https://github.com/rtCamp/wp-tooling/tree/main/composer-packages/phpcs).** The [`rtCamp/wp-phpcs`](https://github.com/rtCamp/wp-phpcs) repository is a read-only mirror that gets pushed during the release process. Please open issues and pull requests in wp-tooling.

Shared PHP_CodeSniffer standards for rtCamp WordPress projects. They combine sniffs from:

- [WordPress Coding Standards](https://github.com/WordPress/WordPress-Coding-Standards) (WPCS)
- [Automattic VIP Coding Standards](https://github.com/Automattic/VIP-Coding-Standards)
- [PHPCompatibility](https://github.com/PHPCompatibility/PHPCompatibility) and [PHPCompatibilityWP](https://github.com/PHPCompatibility/PHPCompatibilityWP)
- [Slevomat Coding Standard](https://github.com/slevomat/coding-standard) (autofixable formatting sniffs in `rtCampWP-Basic`, the rest in `rtCampWP`)

## Standards

| Standard | What it is | Use when |
| --- | --- | --- |
| **`rtCampWP`** | The full strict superset: everything in `rtCampWP-Basic` **plus** short-array enforcement and the Slevomat strict-typing, code-quality and doc-block sniffs (`declare(strict_types=1)`, mandatory parameter/property/return type hints, etc.). | New or public projects ready to adopt strict types. **Default for greenfield work.** |
| **`rtCampWP-Basic`** | WPCS (`WordPress-Extra`) + `WordPress-VIP-Go` + `WordPress-Docs` + `PHPCompatibilityWP`, with modern idioms (`[]`, `?:`) allowed and one-blank-line function spacing. No strict-typing requirements. | Adopting standards on a legacy codebase, or when strict types are not yet practical. |

## Installation

```bash
composer require --dev rtcamp/wp-phpcs
```

This also installs PHPCS and the various coding standard sniffs, so you do not require them yourself.

Two settings in your `composer.json` are needed:

- `phpcompatibility/phpcompatibility-wp` 3 is still in alpha, so set `minimum-stability` to `alpha` and `prefer-stable` to `true`.
- The [PHP_CodeSniffer Standards Composer Installer](https://github.com/PHPCSStandards/composer-installer) registers the standards with PHPCS. Composer runs it only if you allow the plugin.

```json
{
    "minimum-stability": "alpha",
    "prefer-stable": true,
    "config": {
        "allow-plugins": {
            "dealerdirect/phpcodesniffer-composer-installer": true
        }
    }
}
```

Run `vendor/bin/phpcs -i` to check the install. You should see `rtCampWP` and `rtCampWP-Basic` in the list.

## Usage

Add a `phpcs.xml.dist` at your project root that references the standard, and configure it to your specific project:

- the `<file>` paths to scan, and any paths to exclude
- `testVersion` and `minimum_wp_version`
- the `WordPress.NamingConventions.PrefixAllGlobals` prefixes
- the `WordPress.WP.I18n` text domain
- the `WordPress.Files.FileName` mode: `is_theme` for themes, or turned off for PSR-4 file names.

A complete, commented starting point is in [`phpcs.xml.dist.example`](./phpcs.xml.dist.example). Copy it to your project root as `phpcs.xml.dist` and adjust the values as needed.

### Overriding rules

Both standards are a starting point. Exclude or down-tune any sniff in your own `phpcs.xml.dist`:

```xml
<rule ref="rtCampWP">
    <exclude name="SlevomatCodingStandard.TypeHints.DeclareStrictTypes" />
</rule>
```

## License

GPL-2.0-or-later. See [LICENSE](./LICENSE).

<p align="center">
  <a href="https://rtcamp.com"><img src="https://n8e0ka87m9.gdcdn.us/kfnbt046p8/GitHub_Banner.webp" alt="rtCamp" width="100%"></a>
</p>
