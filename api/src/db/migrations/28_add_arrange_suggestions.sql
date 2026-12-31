USE cookhub;

REPLACE INTO dolt_ignore (pattern, ignored) VALUES
    ('recipe_views', true),
    ('local_recipes', true);

CREATE TABLE recipe_views (
    user_id        INT       NOT NULL,
    recipe_id      INT       NOT NULL,
    last_viewed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, recipe_id),
    KEY idx_recipe_views_recipe_id (recipe_id)
);

CREATE TABLE local_recipes (
    recipe_id  INT          NOT NULL,
    prefecture VARCHAR(10)  NOT NULL,
    source_url VARCHAR(255) NOT NULL,
    PRIMARY KEY (recipe_id),
    UNIQUE KEY uq_local_recipes_source_url (source_url),
    KEY idx_local_recipes_prefecture (prefecture)
);

INSERT INTO recipe_views (user_id, recipe_id, last_viewed_at)
SELECT user_id, recipe_id, MAX(seen_at)
FROM (
    SELECT user_id, recipe_id, created_at AS seen_at FROM recipe_stars
    UNION ALL
    SELECT owner_id, parent_recipe_id, created_at FROM recipes WHERE parent_recipe_id IS NOT NULL
    UNION ALL
    SELECT owner_id, recipe_id, updated_at FROM recipes
) seen
GROUP BY user_id, recipe_id;

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', '見たレシピの記録と郷土料理の一覧を追加');
