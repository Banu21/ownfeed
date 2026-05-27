# AIML Claude 3 Sonnet Summarization Guide

This guide details the steps to integrate the AIML API with the X Filtered Stream Backend to summarize tweet text using the `anthropic/claude-3-sonnet` model before it is saved into your Neon PostgreSQL database.

---

## 🤖 AI Summarization Rules

The summarizer uses the Claude model configured with the following content rewriting rules:
1. Summarize the given post.
2. Convert active voice into passive voice.
3. Keep response under 300 characters.
4. Keep important meaning.
5. Return only final text.

---

## 🛠️ Step-by-Step Integration

### Step 1: Configure Environment Variables
Add your AIML API credentials to the environment configuration files to keep them secure.

1. Open your `.env` file and append:
   ```env
   # AIML API Configuration
   AIML_API_KEY=57453bb894a4f7e2be8e6146c4fe7a1f
   ```
2. Also, update your `.env.example` file to include the configuration template:
   ```env
   # AIML API Configuration
   AIML_API_KEY=your_aiml_api_key_here
   ```

### Step 2: Create the Summarization Helper Function
Add a new function `summarizeTweet(text)` in `server.js` using Node's native `fetch` API. This function will call the OpenAI-compatible AIML chat completion endpoint and fallback to the original text in case of network or API errors.

```javascript
// Summarize tweet text using AIML API (Claude 3 Sonnet)
async function summarizeTweet(text) {
  const apiKey = process.env.AIML_API_KEY;
  if (!apiKey || apiKey === 'YOUR_AIML_API_KEY_HERE') {
    console.warn('[AI] AIML API Key not configured. Skipping summarization.');
    return text;
  }

  try {
    console.log('[AI] Requesting Claude summarization for tweet...');
    const response = await fetch('https://api.aimlapi.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: process.env.AIML_MODEL || 'claude-sonnet-4-6',
        messages: [
          {
            role: 'system',
            content: `You are an expert content rewriter.

Rules:
1. Summarize the given post.
2. Convert active voice into passive voice.
3. Keep response under 300 characters.
4. Keep important meaning.
5. Return only final text.`
          },
          {
            role: 'user',
            content: text
          }
        ]
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API responded with status ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const summary = data.choices?.[0]?.message?.content?.trim();
    if (summary) {
      console.log('[AI] Summarization completed successfully.');
      return summary;
    }
    throw new Error('Empty response content received from AIML API.');
  } catch (err) {
    console.error('[AI] Summarization failed, falling back to original text:', err.message);
    return text; // Fallback to original text if API fails
  }
}
```

### Step 3: Inject Summarization before Database Insertion
Update `handleIncomingTweet` in `server.js` to wait for the summary before invoking the PostgreSQL insertion query.

```javascript
// Format and save tweet payload
async function handleIncomingTweet(formattedTweet) {
  tweetCount++;

  // 1. Create console output
  console.log(`\n[LIVE TWEET] --------------------------------------------------`);
  console.log(`👤 Author: ${formattedTweet.author.name} (@${formattedTweet.author.username})`);
  console.log(`📅 Posted At: ${formattedTweet.created_at}`);
  console.log(`📝 Original Text: ${formattedTweet.text}`);
  console.log(`📊 Metrics: Likes: ${formattedTweet.public_metrics.like_count} | Retweets: ${formattedTweet.public_metrics.retweet_count} | Replies: ${formattedTweet.public_metrics.reply_count}`);
  console.log(`🔗 Link: https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`);
  console.log(`-----------------------------------------------------------------\n`);

  // 2. Log to local file (Original Tweet)
  const logEntry = {
    logged_at: new Date().toISOString(),
    tweet: formattedTweet
  };

  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(logEntry) + '\n', 'utf8');
    console.log(`[System] Original tweet saved to local log: ${LOG_FILE}`);
  } catch (err) {
    console.error('[System] Error writing to log file:', err);
  }

  // 3. Summarize the text using Claude via AIML API
  const summarizedText = await summarizeTweet(formattedTweet.text);
  console.log(`📝 Summarized Text: ${summarizedText}`);

  const tweetUrl = `https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`;

  // 4. Insert into Neon PostgreSQL Database (using both original, summarized text, and tweet URL)
  const queryText = `
    INSERT INTO user_post_data (post_id, username, tweet_text, summarize_text, post_created_date, post_retrived_date, tweet_url)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id;
  `;
  
  const values = [
    formattedTweet.id,
    formattedTweet.author.username,
    formattedTweet.text,            // Original text goes into tweet_text
    summarizedText,                 // Summarized text goes into summarize_text
    formattedTweet.created_at,
    new Date(),
    tweetUrl
  ];

  try {
    const result = await pool.query(queryText, values);
    console.log(`[Database] Summarized tweet stored in Neon. Row ID: ${result.rows[0].id}`);
  } catch (err) {
    console.error('[Database] Failed to insert tweet into Neon:', err.message);
  }
}
```

---

## 🧪 Verification Flow

1. **Verify Startup**:
   Start the backend application:
   ```bash
   npm run dev
   ```
2. **Verify Stream logging**:
   When a new tweet event triggers:
   * The server outputs: `[AI] Requesting Claude summarization for tweet...`
   * Following a successful API call, it logs: `[AI] Summarization completed successfully.`
   * The console shows the rewritten summarized text.
   * The server inserts this summary into Neon PostgreSQL database, logging: `[Database] Summarized tweet stored in Neon. Row ID: X`
3. **Verify Database**:
   Verify in your Neon database panel that the records in `user_post_data` now contain passive-voice summaries under 300 characters.
