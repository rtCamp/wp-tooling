<?php
/**
 * Deliberately non-compliant fixture for testing rtCampWP's strict layer.
 *
 *  Checks:
 * - SlevomatCodingStandard.TypeHints.DeclareStrictTypes
 * - SlevomatCodingStandard.TypeHints.MissingAnyTypeHint
 * - Generic.Arrays.DisallowLongArraySyntax
 * among others.
 */

function example_function( $value ) {
	$data = array( 1, 2, 3 );
	return $data[ $value ];
}
