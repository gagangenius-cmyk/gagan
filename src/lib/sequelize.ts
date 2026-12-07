import { QueryTypes, Sequelize } from 'sequelize';
import dotenv from 'dotenv';
import mysql from 'mysql2';
import { isMultiTenant } from './tenancy/host.ts';
import { currentTenant } from './tenancy/context.ts';

// Load environment variables
dotenv.config();

const multiTenant = isMultiTenant();

/**
 * In multi-tenant mode the pool connects to no database at all: every query
 * first switches its connection to the current tenant's database (hook
 * below), so a query that somehow runs without a tenant fails with "No
 * database selected" instead of reading someone else's data.
 */
function connectionUrl(): string {
  const raw = process.env.DATABASE_URL || 'mysql://root:@localhost:3306/dmconsultant_mydmcons_dm';
  if (!multiTenant) return raw;
  const url = new URL(raw);
  url.pathname = '/';
  return url.toString();
}

// Create Sequelize instance
const sequelize = new Sequelize(connectionUrl(), {
  dialect: 'mysql',
  dialectModule: mysql,
  logging: process.env.NODE_ENV === 'development' ? console.log : false,
  // Was max 5, shared by every request and every scheduled job - requests
  // queued for a free connection under load. Size per process; keep
  // (replicas + worker) x max below MySQL's max_connections. In multi-tenant
  // mode the one pool serves every tenant (connections switch databases).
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
});

type TenantConnection = {
  __dmDatabase?: string;
  query: (sql: string, callback: (error: Error | null) => void) => void;
};

if (multiTenant) {
  // Runs before every query - model calls, raw sequelize.query, and the
  // START TRANSACTION of a transaction alike - on the connection that will
  // execute it. A USE is issued only when the connection last served another
  // tenant, so the steady-state cost is one property comparison.
  sequelize.addHook('beforeQuery', async (options, query) => {
    // Statements that touch no table: Sequelize's own SELECT VERSION() before
    // the first query of a process, and the health check's SELECT 1.
    if ((options as { type?: string }).type === QueryTypes.VERSION) return;
    if ((options as { tenantless?: boolean }).tenantless === true) return;
    const tenant = await currentTenant();
    const connection = (query as unknown as { connection: TenantConnection }).connection;
    if (connection.__dmDatabase === tenant.dbName) return;
    connection.__dmDatabase = undefined;
    await new Promise<void>((resolve, reject) => {
      // sql-safe: dbName matches DB_NAME_PATTERN (checked when loaded from the control plane)
      connection.query(`USE \`${tenant.dbName}\``, (error) => (error ? reject(error) : resolve()));
    });
    connection.__dmDatabase = tenant.dbName;
  });
}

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
