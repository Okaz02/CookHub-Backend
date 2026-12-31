USE cookhub;

REPLACE INTO dolt_ignore (pattern, ignored) VALUES
    ('accounts', true),
    ('account_credentials', true),
    ('account_follows', true),
    ('account_kitchens', true),
    ('auth_tokens', true),
    ('pending_registrations', true),
    ('password_resets', true),
    ('rate_limit_hits', true),
    ('uploads', true),
    ('recipes', true),
    ('recipe_collaborators', true),
    ('recipe_stars', true),
    ('recipe_views', true),
    ('local_recipes', true),
    ('recipe_pull_requests', true),
    ('recipe_issues', true),
    ('recipe_pull_request_comments', true),
    ('recipe_events', true),
    ('recipe_commits', true),
    ('setup_tags', true);
