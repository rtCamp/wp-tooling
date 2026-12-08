<?php
/**
 * A constant whose value is an array() list. Slevomat 8.22's
 * SlevomatCodingStandard.Classes.DisallowMultiConstantDefinition reads its commas as separate constants.
 *
 * @package rtCamp\WPPhpcs\Tests
 */

declare( strict_types = 1 );

namespace rtCamp\WPPhpcs\Tests\Fixtures;

/**
 * Sample class.
 */
final class Multi_Constant {
	public const NAMES = array( 'a', 'b' );
}
