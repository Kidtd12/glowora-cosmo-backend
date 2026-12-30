const fs = require('fs');
const path = require('path');
const { sql, connectDB, closeDB } = require('../config/database');

const migrationsDir = path.join(__dirname, '../../database/migrations');

const runMigrations = async () => {
    await connectDB();

    if (!fs.existsSync(migrationsDir)) {
        console.log('No migrations directory found.');
        await closeDB();
        return;
    }

    const files = fs
        .readdirSync(migrationsDir)
        .filter((file) => file.endsWith('.sql'))
        .sort();

    for (const file of files) {
        const filePath = path.join(migrationsDir, file);
        const content = fs.readFileSync(filePath, 'utf8');
        const batches = content
            .split(/^\s*GO\s*$/gim)
            .map((batch) => batch.trim())
            .filter((batch) => batch.length > 0);

        console.log(`Running migration: ${file} (${batches.length} batches)...`);

        for (let i = 0; i < batches.length; i++) {
            try {
                await sql.query(batches[i]);
            } catch (error) {
                console.error(`Failed in ${file} batch ${i + 1}:`, error.message);
                throw error;
            }
        }

        console.log(`Completed migration: ${file}`);
    }

    await closeDB();
    console.log('All migrations completed successfully.');
};

if (require.main === module) {
    runMigrations().catch(async (error) => {
        console.error('Migration failed:', error.message);
        await closeDB();
        process.exit(1);
    });
}

module.exports = { runMigrations };
