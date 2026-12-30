require('dotenv').config();

const app = require('./app');
const { connectDB, closeDB } = require('./config/database');

const PORT = process.env.PORT || 5050;

const startServer = async () => {
    try {
        if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
            throw new Error('JWT_SECRET must be set in .env and be at least 16 characters long (32+ recommended).');
        }

        await connectDB();

        const server = app.listen(PORT, () => {
            console.log(`Glowora API running on port ${PORT}`);
            console.log(`Local URL: http://localhost:${PORT}`);
        });

        const shutdown = async (signal) => {
            console.log(`\n${signal} received. Shutting down gracefully...`);
            server.close(async () => {
                await closeDB();
                process.exit(0);
            });
        };

        process.on('SIGINT', () => shutdown('SIGINT'));
        process.on('SIGTERM', () => shutdown('SIGTERM'));
    } catch (error) {
        console.error('Unable to start application:', error.message);
        process.exit(1);
    }
};

startServer();
