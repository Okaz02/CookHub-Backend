-- Proposals get a comment thread.
USE cookhub;

CREATE TABLE IF NOT EXISTS recipe_pull_request_comments (
    id              INT       NOT NULL AUTO_INCREMENT,
    pull_request_id INT       NOT NULL,
    user_id         INT       NOT NULL,
    body            TEXT      NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_recipe_pull_request_comments_pull_request_id (pull_request_id)
);

REPLACE INTO dolt_ignore (pattern, ignored) VALUES ('recipe_pull_request_comments', true);
