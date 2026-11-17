-- Issues become 「作ってみた」reports tied to the version that was cooked, and proposals get
-- comments and the reports they answer.
USE cookhub;

ALTER TABLE recipe_issues ADD COLUMN commit_hash VARCHAR(64) NULL AFTER user_id;
ALTER TABLE recipe_issues ADD COLUMN servings INT NULL AFTER commit_hash;
ALTER TABLE recipe_issues ADD COLUMN saltiness ENUM('light', 'right', 'strong') NULL AFTER servings;
ALTER TABLE recipe_issues ADD COLUMN sweetness ENUM('light', 'right', 'strong') NULL AFTER saltiness;
UPDATE recipe_issues SET content = CONCAT_WS('\n', title, content);
ALTER TABLE recipe_issues DROP COLUMN title;
ALTER TABLE recipe_issues DROP COLUMN updated_at;

-- Reports a proposal answers; merging the proposal closes them.
CREATE TABLE IF NOT EXISTS recipe_pull_request_issues (
    pull_request_id INT NOT NULL,
    issue_id        INT NOT NULL,
    PRIMARY KEY (pull_request_id, issue_id),
    KEY idx_recipe_pull_request_issues_issue_id (issue_id)
);

-- The conversation on a proposal, such as "I'll take it if you change this part".
CREATE TABLE IF NOT EXISTS recipe_pull_request_comments (
    id              INT       NOT NULL AUTO_INCREMENT,
    pull_request_id INT       NOT NULL,
    user_id         INT       NOT NULL,
    body            TEXT      NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_recipe_pull_request_comments_pull_request_id (pull_request_id)
);

REPLACE INTO dolt_ignore (pattern, ignored) VALUES
    ('recipe_pull_request_issues', true),
    ('recipe_pull_request_comments', true);
