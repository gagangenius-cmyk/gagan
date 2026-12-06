import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';
import mysql from 'mysql2';

// Load environment variables
dotenv.config();

// Create Sequelize instance
const sequelize = new Sequelize(
  process.env.DATABASE_URL || 'mysql://root:@localhost:3306/dmconsultant_mydmcons_dm',
  {
    dialect: 'mysql',
    dialectModule: mysql,
    logging: process.env.NODE_ENV === 'development' ? console.log : false,
    // Was max 5, shared by every request and every scheduled job - requests
    // queued for a free connection under load. Size per process; keep
    // (replicas + worker) x max below MySQL's max_connections.
    pool: {
      max: Number(process.env.DB_POOL_MAX) || 20,
      min: Number(process.env.DB_POOL_MIN) || 2,
      acquire: 30000,
      idle: 10000,
      evict: 1000,
    },
    define: {
      timestamps: false,
      freezeTableName: true,
    },
    dialectOptions: {
      dateStrings: true,
      typeCast: true,
    },
  }
);

// Test the connection
const connectDB = async () => {
  try {
    await sequelize.authenticate();
    console.log('✅ Database connected successfully with Sequelize');
  } catch (error) {
    // Do NOT process.exit() here: this runs inside request handlers, so a
    // brief database blip used to kill the whole web server. Let the request
    // fail; the next one retries the connection.
    console.error('❌ Unable to connect to the database:', error);
    throw error;
  }
};

export { sequelize, connectDB };