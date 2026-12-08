<?php
/**
 * An import used only in a doc block, which UnusedUses must not delete.
 *
 * @package rtCamp\WPPhpcs\Tests
 */

declare( strict_types = 1 );

namespace rtCamp\WPPhpcs\Tests\Fixtures;

use WP_Post;

/**
 * Returns the posts' IDs.
 *
 * @param array<int, WP_Post> $posts Posts.
 *
 * @return array<int, int>
 */
function get_post_ids( array $posts ): array {
	return wp_list_pluck( $posts, 'ID' );
}
