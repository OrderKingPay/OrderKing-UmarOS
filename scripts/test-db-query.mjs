import pg from 'pg';
import dotenv from 'dotenv';
dotenv.config({ path: './.env' });
const { Pool } = pg;

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL environment variable is required.');
}
const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false }
});

async function run() {
  try {
    const res = await pool.query('SELECT id, name, city, latitude, longitude, is_active FROM restaurants LIMIT 10');
    console.log('RESTAURANTS IN DB:', JSON.stringify(res.rows, null, 2));
    const resItems = await pool.query('SELECT count(*) FROM menu_items');
    console.log('TOTAL MENU ITEMS IN DB:', resItems.rows[0]);
  } catch (err) {
    console.error('Error querying DB:', err);
  } finally {
    await pool.end();
  }
}
run();
