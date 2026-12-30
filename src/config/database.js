const sql = require('mssql/msnodesqlv8');
require('dotenv').config();

const buildDbConfig = () => {
    const config = {
        server: process.env.DB_SERVER,
        database: process.env.DB_NAME,
        driver: 'ODBC Driver 18 for SQL Server',
        options: {
            instanceName: process.env.DB_INSTANCE,
            trustServerCertificate: true,
            encrypt: false
        },
        pool: {
            max: 15,
            min: 0,
            idleTimeoutMillis: 30000
        },
        connectionTimeout: 30000,
        requestTimeout: 30000
    };

    if (process.env.DB_USER && process.env.DB_PASSWORD) {
        config.user = process.env.DB_USER;
        config.password = process.env.DB_PASSWORD;
        config.options.trustedConnection = false;
    } else {
        config.options.trustedConnection = true;
    }

    return config;
};

let poolPromise = null;

const connectDB = async () => {
    if (!process.env.DB_SERVER || !process.env.DB_NAME) {
        throw new Error('DB_SERVER and DB_NAME environment variables are required.');
    }

    try {
        if (!poolPromise) {
            poolPromise = sql.connect(buildDbConfig());
        }
        const pool = await poolPromise;
        console.log('Connected to Microsoft SQL Server!');
        console.log(`Database: ${process.env.DB_NAME}`);
        return pool;
    } catch (error) {
        poolPromise = null;
        console.error('Database connection failed:', error.message);
        throw error;
    }
};

const closeDB = async () => {
    try {
        await sql.close();
        poolPromise = null;
    } catch (error) {
        console.error('Error closing database connection:', error.message);
    }
};

const beginTransaction = async () => {
    const transaction = new sql.Transaction();
    await transaction.begin();
    let settled = false;

    return {
        transaction,
        request: () => new sql.Request(transaction),
        commit: async () => {
            if (!settled) {
                settled = true;
                await transaction.commit();
            }
        },
        rollback: async () => {
            if (!settled) {
                settled = true;
                try {
                    await transaction.rollback();
                } catch (_) {
                    // Transaction may already be aborted by SQL Server
                }
            }
        }
    };
};

module.exports = { sql, connectDB, closeDB, beginTransaction };
