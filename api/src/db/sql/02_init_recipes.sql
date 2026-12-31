USE cookhub;

-- Unversioned registry. base_commit is the commit at which a fork last matched its parent;
-- proposals replay the fork's changes since then onto the parent.
-- public_id is the only recipe id the API exposes, so ids cannot be enumerated.
CREATE TABLE recipes (
    recipe_id             INT                         NOT NULL AUTO_INCREMENT,
    public_id             CHAR(12)                    NOT NULL,
    owner_id              INT                         NOT NULL,
    parent_recipe_id      INT                         NULL,
    visibility            ENUM('public', 'private')   NOT NULL DEFAULT 'public',
    base_commit           VARCHAR(64)                 NULL,
    created_at            TIMESTAMP                   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMP                   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    remaining_ancestor_id INT                         NULL,
    PRIMARY KEY (recipe_id),
    UNIQUE KEY uq_recipes_public_id (public_id),
    KEY idx_recipes_owner_id (owner_id),
    KEY idx_recipes_parent_recipe_id (parent_recipe_id),
    KEY idx_recipes_updated_at (updated_at),
    KEY idx_recipes_remaining_ancestor_id (remaining_ancestor_id)
);

-- viewer only matters while the recipe is private; editors can also edit.
CREATE TABLE recipe_collaborators (
    recipe_id  INT                        NOT NULL,
    user_id    INT                        NOT NULL,
    role       ENUM('editor', 'viewer')   NOT NULL DEFAULT 'editor',
    created_at TIMESTAMP                  NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (recipe_id, user_id),
    KEY idx_recipe_collaborators_user_id (user_id)
);

CREATE TABLE recipe_stars (
    recipe_id  INT       NOT NULL,
    user_id    INT       NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (recipe_id, user_id),
    KEY idx_recipe_stars_user_id (user_id)
);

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

CREATE TABLE recipe_pull_requests (
    id                 INT                                NOT NULL AUTO_INCREMENT,
    target_recipe_id   INT                                NOT NULL,
    source_recipe_id   INT                                NOT NULL,
    user_id            INT                                NOT NULL,
    title              VARCHAR(255)                       NOT NULL,
    content            TEXT                               NULL,
    status             ENUM('open', 'merged', 'closed')   NOT NULL DEFAULT 'open',
    merged_commit_hash VARCHAR(64)                        NULL,
    created_at         TIMESTAMP                          NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP                          NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    merged_at          TIMESTAMP                          NULL,
    closed_at          TIMESTAMP                          NULL,
    PRIMARY KEY (id),
    KEY idx_recipe_pull_requests_target_recipe_id (target_recipe_id),
    KEY idx_recipe_pull_requests_source_recipe_id (source_recipe_id),
    KEY idx_recipe_pull_requests_user_id (user_id)
);

-- Activity log for feeds and rankings; the recipe content itself is versioned in Dolt.
CREATE TABLE recipe_events (
    id          INT                                                      NOT NULL AUTO_INCREMENT,
    recipe_id   INT                                                      NOT NULL,
    actor_id    INT                                                      NOT NULL,
    kind        ENUM('create', 'update', 'arrange', 'merge', 'restore')  NOT NULL,
    message     VARCHAR(255)                                             NOT NULL,
    -- The line the feed shows under the event: what the author wrote, which proposal was merged,
    -- or where an arrangement came from. NULL when the commit message was generated.
    feed_note   VARCHAR(255)                                             NULL,
    commit_hash VARCHAR(64)                                              NULL,
    created_at  TIMESTAMP                                                NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_recipe_events_recipe_id (recipe_id, created_at),
    KEY idx_recipe_events_actor_id (actor_id, created_at),
    KEY idx_recipe_events_created_at (created_at)
);

CREATE TABLE recipe_commits (
    recipe_id   INT         NOT NULL,
    commit_hash VARCHAR(64) NOT NULL,
    author_id   INT         NULL,
    PRIMARY KEY (recipe_id, commit_hash)
);

CREATE TABLE recipe_issues (
    id         INT                       NOT NULL AUTO_INCREMENT,
    recipe_id  INT                       NOT NULL,
    user_id    INT                       NOT NULL,
    title      VARCHAR(255)              NOT NULL,
    content    TEXT                      NULL,
    status     ENUM('open', 'closed')    NOT NULL DEFAULT 'open',
    created_at TIMESTAMP                 NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP                 NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    closed_at  TIMESTAMP                 NULL,
    PRIMARY KEY (id),
    KEY idx_recipe_issues_recipe_id (recipe_id)
);

-- The conversation on a proposal, such as "I'll take it if you change this part".
CREATE TABLE recipe_pull_request_comments (
    id              INT       NOT NULL AUTO_INCREMENT,
    pull_request_id INT       NOT NULL,
    user_id         INT       NOT NULL,
    body            TEXT      NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_recipe_pull_request_comments_pull_request_id (pull_request_id)
);
