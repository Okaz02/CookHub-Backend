USE cookhub;

ALTER TABLE recipes ADD COLUMN remaining_ancestor_id INT NULL;
ALTER TABLE recipes ADD KEY idx_recipes_remaining_ancestor_id (remaining_ancestor_id);
