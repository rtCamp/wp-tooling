<?php
/**
 * Deliberately non-compliant fixture for testing rtCampWP's strict layer.
 *
 *  Checks:
 * - SlevomatCodingStandard.TypeHints.DeclareStrictTypes
 * - SlevomatCodingStandard.TypeHints.MissingAnyTypeHint
 * - Generic.Arrays.DisallowLongArraySyntax
 * - SlevomatCodingStandard.Classes.DisallowLateStaticBindingForConstants
 * - SlevomatCodingStandard.Functions.DisallowEmptyFunction
 * - SlevomatCodingStandard.Namespaces.MultipleUsesPerLine
 * among others.
 */

use Example\{First_Dependency, Second_Dependency};

function example_function( $value ) {
	$data = array( 1, 2, 3 );
	return $data[ $value ];
}

function example_empty_function() {
}
