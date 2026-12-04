-- Heat sources and tools become one list, 器具. Names are kept as they are; nothing is renamed.
-- recipe_tools.kind stays so older versions in the Dolt history still read, but only 'tool' is written.
USE cookhub;

INSERT IGNORE INTO recipe_tools (recipe_id, kind, name)
    SELECT recipe_id, 'tool', name FROM recipe_tools WHERE kind = 'heat';
DELETE FROM recipe_tools WHERE kind = 'heat';

INSERT IGNORE INTO setup_tags (kind, name)
    SELECT 'tool', name FROM setup_tags WHERE kind = 'heat' ORDER BY id;
DELETE FROM setup_tags WHERE kind = 'heat';

UPDATE account_kitchens SET tools = JSON_MERGE_PRESERVE(heat_sources, tools);
ALTER TABLE account_kitchens DROP COLUMN heat_sources;

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', '熱源を器具にまとめる');
