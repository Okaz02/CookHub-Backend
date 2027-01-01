USE cookhub;

REPLACE INTO dolt_ignore (pattern, ignored) VALUES ('recipe_commits', true);

CREATE TABLE recipe_commits (
    recipe_id   INT         NOT NULL,
    commit_hash VARCHAR(64) NOT NULL,
    author_id   INT         NULL,
    PRIMARY KEY (recipe_id, commit_hash)
);

INSERT INTO recipe_commits (recipe_id, commit_hash, author_id)
SELECT d.recipe_id, d.commit_hash,
       (SELECT MIN(e.actor_id) FROM recipe_events e WHERE e.recipe_id = d.recipe_id AND e.commit_hash = d.commit_hash)
FROM (
    SELECT to_recipe_id AS recipe_id, to_commit AS commit_hash FROM dolt_diff_recipe_contents WHERE to_recipe_id IS NOT NULL
    UNION
    SELECT from_recipe_id, to_commit FROM dolt_diff_recipe_contents WHERE from_recipe_id IS NOT NULL
    UNION
    SELECT to_recipe_id AS recipe_id, to_commit AS commit_hash FROM dolt_diff_recipe_tools WHERE to_recipe_id IS NOT NULL
    UNION
    SELECT from_recipe_id, to_commit FROM dolt_diff_recipe_tools WHERE from_recipe_id IS NOT NULL
    UNION
    SELECT to_recipe_id AS recipe_id, to_commit AS commit_hash FROM dolt_diff_recipe_ingredients WHERE to_recipe_id IS NOT NULL
    UNION
    SELECT from_recipe_id, to_commit FROM dolt_diff_recipe_ingredients WHERE from_recipe_id IS NOT NULL
    UNION
    SELECT to_recipe_id AS recipe_id, to_commit AS commit_hash FROM dolt_diff_recipe_steps WHERE to_recipe_id IS NOT NULL
    UNION
    SELECT from_recipe_id, to_commit FROM dolt_diff_recipe_steps WHERE from_recipe_id IS NOT NULL
) d
JOIN recipes r ON r.recipe_id = d.recipe_id
JOIN dolt_log l ON l.commit_hash = d.commit_hash;

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', 'レシピごとのコミットの一覧を追加');
