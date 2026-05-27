const { Pool } = require('pg');
require('dotenv').config();

// Initialize database connection pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Neon PostgreSQL
  }
});

// Test database connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('[Database] Connection failed:', err.message);
  } else {
    console.log('[Database] Connected successfully to Neon PostgreSQL.');
  }
});

// Get active usernames to monitor
async function getActiveUsernames() {
  const res = await pool.query('SELECT username FROM user_list WHERE isactive = TRUE');
  return res.rows.map(row => row.username);
}

// Insert tweet record
async function insertTweetPost(formattedTweet, combinedSummary, tweetUrl) {
  const queryText = `
    INSERT INTO user_post_data (post_id, username, tweet_text, summarize_text, post_created_date, post_retrived_date, tweet_url, media)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING id;
  `;

  const values = [
    formattedTweet.id,
    formattedTweet.author.username,
    formattedTweet.text,
    combinedSummary, // Store the concatenated summary text
    formattedTweet.created_at,
    new Date(), // today's date
    tweetUrl,
    JSON.stringify(formattedTweet.media || [])
  ];

  const result = await pool.query(queryText, values);
  return result.rows[0].id;
}

// Fetch recent posts
async function getRecentPosts(limit = 50) {
  const result = await pool.query('SELECT * FROM user_post_data ORDER BY post_retrived_date DESC LIMIT $1', [limit]);
  return result.rows;
}

// Is DB Configured
function isDatabaseConfigured() {
  return !!process.env.DATABASE_URL;
}

module.exports = {
  getActiveUsernames,
  insertTweetPost,
  getRecentPosts,
  isDatabaseConfigured
};
