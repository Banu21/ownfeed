# Neon PostgreSQL Database Integration Guide

This guide details the steps to integrate the Neon PostgreSQL database into the X Filtered Stream Backend. Whenever a live tweet is received and formatted, it will be automatically inserted into the `user_post_data` table on your Neon PostgreSQL database.

---

## 📊 Database Schema Reference

The target table `user_post_data` is configured in Neon with the following structure:

```sql
CREATE TABLE user_post_data (
    id SERIAL PRIMARY KEY,
    post_id VARCHAR(100),
    username VARCHAR(100),
    post_created_date TIMESTAMP,
    tweet_text TEXT,
    summarize_text TEXT,
    post_retrived_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    tweet_url VARCHAR(255)
);
```

---

## 🛠️ Step-by-Step Integration Plan

### Step 1: Install the PostgreSQL Driver
We need to install the Node.js PostgreSQL client package (`pg`) to handle the connection pool and execute queries.

```bash
npm install pg
```

### Step 2: Configure the Database Connection URL
We must keep the database credentials secure by defining the database URL in the environment variables.

1. Open your `.env` file and append the connection URL:
   ```env
   DATABASE_URL=postgresql://neondb_owner:npg_oACPcRZwm9Q5@ep-falling-cherry-aqqhvk0b.c-8.us-east-1.aws.neon.tech/neondb?sslmode=require
   ```
2. Also, update your `.env.example` file to include the template:
   ```env
   DATABASE_URL=your_neon_postgres_connection_string_here
   ```

### Step 3: Initialize the PostgreSQL Pool in Code
We will import `pg` and set up a connection pool in `server.js` using `process.env.DATABASE_URL`. This allows the server to efficiently reuse database connections.

```javascript
const { Pool } = require('pg');

// Initialize Database Pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Neon SSL connection
  }
});
```

### Step 4: Test the Database Connection on Startup
To ensure connection details are correct, we will test the database connection during the server initialization.

```javascript
// Test database connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('[Database] Connection failed:', err.message);
  } else {
    console.log('[Database] Connected successfully to Neon PostgreSQL.');
  }
});
```

### Step 5: Update the Tweet Handler to Insert Data
We will modify the `handleIncomingTweet` function in `server.js` to insert the incoming tweet details into the Neon database:

```javascript
// Format and save tweet payload
async function handleIncomingTweet(formattedTweet) {
  tweetCount++;

  // 1. Create console output
  console.log(`\n[LIVE TWEET] --------------------------------------------------`);
  console.log(`👤 Author: ${formattedTweet.author.name} (@${formattedTweet.author.username})`);
  console.log(`📅 Posted At: ${formattedTweet.created_at}`);
  console.log(`📝 Text: ${formattedTweet.text}`);
  console.log(`📊 Metrics: Likes: ${formattedTweet.public_metrics.like_count} | Retweets: ${formattedTweet.public_metrics.retweet_count} | Replies: ${formattedTweet.public_metrics.reply_count}`);
  console.log(`🔗 Link: https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`);
  console.log(`-----------------------------------------------------------------\n`);

  // 2. Log to local file (Newline-Delimited JSON)
  const logEntry = {
    logged_at: new Date().toISOString(),
    tweet: formattedTweet
  };

  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(logEntry) + '\n', 'utf8');
    console.log(`[System] Tweet saved to ${LOG_FILE}`);
  } catch (err) {
    console.error('[System] Error writing to log file:', err);
  }

  // 3. Insert into Neon PostgreSQL Database
  const tweetUrl = `https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`;
  const queryText = `
    INSERT INTO user_post_data (post_id, username, tweet_text, summarize_text, post_created_date, post_retrived_date, tweet_url)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id;
  `;
  
  const values = [
    formattedTweet.id,
    formattedTweet.author.username,
    formattedTweet.text,
    '', // Here we can store raw tweet or pass empty string (updated below in summarization guide)
    formattedTweet.created_at, // Automatically parsed to TIMESTAMP
    new Date(), // Current timestamp for post_retrived_date
    tweetUrl
  ];

  try {
    const result = await pool.query(queryText, values);
    console.log(`[Database] Tweet successfully stored in Neon. Row ID: ${result.rows[0].id}`);
  } catch (err) {
    console.error('[Database] Failed to insert tweet:', err.message);
  }
}
```

---

## 🔍 Verification Flow

1. **Verify Connection**:
   Start the server with `npm run dev`. You should see `[Database] Connected successfully to Neon PostgreSQL.` in the terminal logs.
2. **Verify Insertions**:
   When a new post is detected by the filtered stream, the console should output:
   `[Database] Tweet successfully stored in Neon. Row ID: X`
3. **Query Database**:
   Verify in your Neon console that the records are correctly populated in the `user_post_data` table.
