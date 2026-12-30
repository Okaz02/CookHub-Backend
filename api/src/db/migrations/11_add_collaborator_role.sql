-- Members can be view-only; existing members keep editing.
USE cookhub;

ALTER TABLE recipe_collaborators
    ADD COLUMN role ENUM('editor', 'viewer') NOT NULL DEFAULT 'editor' AFTER user_id;
