USE cookhub;

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-init <init@cookhub.local>', '-m', 'Initial recipe content schema');
