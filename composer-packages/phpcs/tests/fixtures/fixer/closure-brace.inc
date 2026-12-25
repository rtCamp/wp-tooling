<?php
/**
 * An array inside a closure whose closing brace shares a line with its last
 * statement. ScopeIndent and ArrayIndentation fight over it until the brace
 * gets its own line.
 *
 * @package rtCamp\WPPhpcs\Tests
 */

declare( strict_types = 1 );

namespace rtCamp\WPPhpcs\Tests\Fixtures;

register(
	[
		'callback' => static function (): array {
			return [ 'test' => 'result' ]; },
		'meta'     => [
			'public' => true,
		],
	]
);
