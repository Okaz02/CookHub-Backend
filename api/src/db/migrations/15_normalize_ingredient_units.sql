-- Units are now picked from a fixed list. Old spellings are folded into it; units outside
-- the list stay as they are until the recipe is next edited, where a unit must be picked.
USE cookhub;

UPDATE recipe_ingredients SET unit = 'mL' WHERE unit IN ('ml', 'ML', 'Ml', 'cc', 'CC', 'ｍｌ', 'ｃｃ');
UPDATE recipe_ingredients SET unit = 'g' WHERE unit IN ('ｇ', 'グラム');
UPDATE recipe_ingredients SET unit = 'kg' WHERE unit IN ('ｋｇ', 'キロ');
UPDATE recipe_ingredients SET unit = '大さじ' WHERE unit = '大匙';
UPDATE recipe_ingredients SET unit = '小さじ' WHERE unit = '小匙';
UPDATE recipe_ingredients SET amount = NULL WHERE unit IN ('少々', '適量', '適宜');

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', '材料の単位の表記をそろえる');
