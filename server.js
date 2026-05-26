const express = require('express');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { TwitterApi, ETwitterStreamEvent } = require('twitter-api-v2');
const { Pool } = require('pg');

// Load environment variables
dotenv.config();

const app = express();
app.use(express.json()); // Enable parsing of JSON body payloads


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

const PORT = process.env.PORT || 3000;
const LOG_FILE = path.join(__dirname, 'tweets.log');

// Global state
let currentStream = null;
let streamStatus = 'disconnected'; // 'connected', 'disconnected', 'reconnecting'
let tweetCount = 0;

// Dynamically resolve X client by reading the .env file fresh
function getTwitterClient() {
  dotenv.config({ override: true });
  const token = process.env.TWITTER_BEARER_TOKEN;
  if (token && token !== 'YOUR_X_BEARER_TOKEN_HERE') {
    return new TwitterApi(token);
  }
  return null;
}

// Global Bluesky state
let bskySession = null;

// Authenticate and cache session token for Bluesky
async function getBlueskySession(forceRefresh = false) {
  if (bskySession && !forceRefresh) {
    return bskySession;
  }

  const handle = process.env.BLUESKY_HANDLE;
  const password = process.env.BLUESKY_APP_PASSWORD;

  if (!handle || !password) {
    throw new Error('Bluesky credentials not configured in environment variables.');
  }

  try {
    console.log('[Bluesky] Authenticating and creating new session...');
    const response = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        identifier: handle,
        password: password
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Session creation failed with status ${response.status}: ${errText}`);
    }

    const data = await response.json();
    bskySession = {
      accessJwt: data.accessJwt,
      did: data.did,
      handle: data.handle
    };
    console.log(`[Bluesky] Successfully authenticated. User DID: ${bskySession.did}`);
    return bskySession;
  } catch (err) {
    console.error('[Bluesky] Session authentication failed:', err.message);
    throw err;
  }
}

// Post content to Bluesky with validation, error handling, and retries
async function postToBluesky(text, facets = null, reply = null, retries = 3) {
  // Validate character limit (<= 300)
  if (!text || text.trim() === '') {
    throw new Error('Post content cannot be empty.');
  }

  if (text.length > 300) {
    throw new Error(`Content length (${text.length} chars) exceeds the Bluesky limit of 300 characters.`);
  }

  let attempt = 0;
  while (attempt < retries) {
    attempt++;
    try {
      const session = await getBlueskySession();

      console.log(`[Bluesky] Publishing post (Attempt ${attempt}/${retries})...`);
      const record = {
        $type: 'app.bsky.feed.post',
        text: text,
        createdAt: new Date().toISOString()
      };
      if (facets) {
        record.facets = facets;
      }
      if (reply) {
        record.reply = reply;
      }

      const response = await fetch('https://bsky.social/xrpc/com.atproto.repo.createRecord', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.accessJwt}`
        },
        body: JSON.stringify({
          repo: session.did,
          collection: 'app.bsky.feed.post',
          record: record
        })
      });

      // Handle token expiration/invalid session (400 or 401)
      if (response.status === 401 || response.status === 400) {
        const errText = await response.text();
        console.warn(`[Bluesky] Session validation failed (${response.status}: ${errText}). Refreshing session...`);
        await getBlueskySession(true); // force session refresh
        if (attempt < retries) {
          continue; // retry immediately
        }
      }

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Post publication failed with status ${response.status}: ${errText}`);
      }

      const data = await response.json();
      console.log('[Bluesky] Post successfully published! URI:', data.uri);
      return data; // returns { uri, cid }
    } catch (err) {
      console.error(`[Bluesky] Attempt ${attempt} failed:`, err.message);
      if (attempt >= retries) {
        throw err;
      }
      // Exponential backoff delay
      const delay = Math.pow(2, attempt) * 1000;
      console.log(`[Bluesky] Retrying in ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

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

// Fallback text chunking when AIML API fails
function chunkTextFallback(text) {
  const maxChunkLen = 277; // leave room for '...'
  const chunks = [];
  
  let tempText = text;
  while (tempText.length > 0) {
    if (tempText.length <= maxChunkLen) {
      chunks.push(tempText);
      break;
    }
    // Find last space to slice cleanly
    let sliceIndex = tempText.lastIndexOf(' ', maxChunkLen);
    if (sliceIndex <= 0) {
      sliceIndex = maxChunkLen;
    }
    chunks.push(tempText.substring(0, sliceIndex).trim());
    tempText = tempText.substring(sliceIndex).trim();
  }
  return chunks;
}

// Summarize tweet text using AIML API (Claude 3 Sonnet) into thread chunks
async function summarizeTweetToThread(text, username, tweetUrl) {
  const apiKey = process.env.AIML_API_KEY;
  if (!apiKey || apiKey === 'YOUR_AIML_API_KEY_HERE') {
    console.warn('[AI] AIML API Key not configured. Skipping summarization.');
    return chunkTextFallback(text);
  }

  try {
    console.log('[AI] Requesting Claude thread summarization for tweet...');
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
Summarize the given text into concise Bluesky thread posts.

Rules:
1. Output your response as a valid JSON object containing an array of strings in the key "chunks". Example: {"chunks": ["post 1", "post 2"]}
2. Convert active voice into passive voice.
3. Each chunk must be strictly under 280 characters.
4. The final chunk must be strictly under 180 characters to leave space for attribution.
5. Do NOT include any attribution or credit link (e.g. "Source: ...") in your output.
6. Preserve the overall meaning and important context.
7. Return only the JSON object, do not wrap in markdown codeblocks.`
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
    const content = data.choices?.[0]?.message?.content?.trim();
    if (content) {
      try {
        // Strip markdown code block markers if present
        let cleanJson = content;
        if (cleanJson.startsWith('```')) {
          cleanJson = cleanJson.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
        }
        const parsed = JSON.parse(cleanJson);
        if (parsed && Array.isArray(parsed.chunks) && parsed.chunks.length > 0) {
          console.log(`[AI] Thread summarization completed successfully. Generated ${parsed.chunks.length} chunks.`);
          return parsed.chunks;
        }
      } catch (parseErr) {
        console.warn('[AI] Failed to parse JSON response from Claude, attempting markdown block extraction:', parseErr.message);
        const jsonMatch = content.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed && Array.isArray(parsed.chunks) && parsed.chunks.length > 0) {
            return parsed.chunks;
          }
        }
      }
    }
    throw new Error('Empty or invalid response content received from AIML API.');
  } catch (err) {
    console.error('[AI] Summarization failed, falling back to manual chunking:', err.message);
    return chunkTextFallback(text);
  }
}


// Format and save tweet payload
async function handleIncomingTweet(formattedTweet) {
  tweetCount++;

  // Create console output
  console.log(`\n[LIVE TWEET] --------------------------------------------------`);
  console.log(`👤 Author: ${formattedTweet.author.name} (@${formattedTweet.author.username})`);
  console.log(`📅 Posted At: ${formattedTweet.created_at}`);
  console.log(`📝 Original Text: ${formattedTweet.text}`);
  console.log(`📊 Metrics: Likes: ${formattedTweet.public_metrics.like_count} | Retweets: ${formattedTweet.public_metrics.retweet_count} | Replies: ${formattedTweet.public_metrics.reply_count}`);
  console.log(`🔗 Link: https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`);
  console.log(`-----------------------------------------------------------------\n`);

  // Log to local file (Newline-Delimited JSON)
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

  const tweetUrl = `https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`;

  // Summarize the text using Claude via AIML API into thread chunks
  const chunks = await summarizeTweetToThread(formattedTweet.text, formattedTweet.author.username, tweetUrl);
  
  // Append credit block to the last chunk of the thread (guaranteed to be inside the last chunk)
  const creditText = `\n\nSource: @${formattedTweet.author.username} on X\nOriginal Post:\n${tweetUrl}`;
  let lastChunk = chunks[chunks.length - 1];
  const maxLastChunkLength = 280 - creditText.length;
  if (lastChunk.length > maxLastChunkLength) {
    console.warn(`[System] Last chunk length (${lastChunk.length}) + credit exceeds 280. Truncating last chunk.`);
    lastChunk = lastChunk.substring(0, maxLastChunkLength - 3) + '...';
  }
  chunks[chunks.length - 1] = lastChunk + creditText;

  console.log(`📝 Summarized Text Chunks (with credits inside last chunk):`, chunks);

  const combinedSummary = chunks.join('\n\n');

  // Insert into Neon PostgreSQL Database
  const queryText = `
    INSERT INTO user_post_data (post_id, username, tweet_text, summarize_text, post_created_date, post_retrived_date, tweet_url)
    VALUES ($1, $2, $3, $4, $5, $6, $7)
    RETURNING id;
  `;

  const values = [
    formattedTweet.id,
    formattedTweet.author.username,
    formattedTweet.text,
    combinedSummary, // Store the concatenated summary text
    formattedTweet.created_at,
    new Date(), // today's date
    tweetUrl
  ];

  try {
    const result = await pool.query(queryText, values);
    console.log(`[Database] Tweet stored in Neon successfully. Row ID: ${result.rows[0].id}`);
  } catch (err) {
    console.error('[Database] Failed to insert tweet into Neon:', err.message);
  }

  // Post summarized thread to Bluesky in a loop
  try {
    console.log('[Bluesky] Initiating automated thread posting...');
    let rootPost = null;
    let parentPost = null;

    for (let i = 0; i < chunks.length; i++) {
      const chunkText = chunks[i];
      let facets = null;

      // Construct link facet for the tweet URL if it is included in this chunk
      if (chunkText.includes(tweetUrl)) {
        const beforeUrlText = chunkText.slice(0, chunkText.indexOf(tweetUrl));
        const byteStart = Buffer.from(beforeUrlText, 'utf8').length;
        const byteEnd = byteStart + Buffer.from(tweetUrl, 'utf8').length;

        facets = [
          {
            index: {
              byteStart: byteStart,
              byteEnd: byteEnd
            },
            features: [
              {
                $type: 'app.bsky.richtext.facet#link',
                uri: tweetUrl
              }
            ]
          }
        ];
      }

      let reply = null;
      if (rootPost && parentPost) {
        reply = {
          root: rootPost,
          parent: parentPost
        };
      }

      console.log(`[Bluesky] Posting thread chunk ${i + 1}/${chunks.length}...`);
      const bskyResult = await postToBluesky(chunkText, facets, reply);
      
      // Cache root post and set parent post for the next chunk
      if (i === 0) {
        rootPost = { uri: bskyResult.uri, cid: bskyResult.cid };
      }
      parentPost = { uri: bskyResult.uri, cid: bskyResult.cid };
    }
    console.log('[Bluesky] Thread posted successfully.');
  } catch (err) {
    console.error('[Bluesky] Thread posting failed:', err.message);
  }
}

// Configure X Stream Rules
async function setupStreamRules() {
  const client = getTwitterClient();
  if (!client) {
    console.error('[Stream] Cannot sync rules: Bearer Token not configured in .env.');
    return;
  }

  const rules = [
    { value: '(from:marionawfal OR from:guydealership OR from:kobeissiletter)', tag: 'tracked_users' }
  ];

  try {
    console.log('[Stream] Syncing rules with X API...');
    const currentRules = await client.v2.streamRules();

    // Clear existing rules to ensure correct setup
    if (currentRules.data && currentRules.data.length > 0) {
      const ids = currentRules.data.map(rule => rule.id);
      console.log(`[Stream] Deleting ${ids.length} existing rules...`);
      await client.v2.updateStreamRules({
        delete: { ids: ids }
      });
    }

    // Set new rules
    console.log('[Stream] Creating rules for: marionawfal, guydealership, kobeissiletter...');
    await client.v2.updateStreamRules({
      add: rules
    });
    console.log('[Stream] Rules synchronized successfully.');
  } catch (err) {
    console.error('[Stream] Error setting stream rules:', err);
    throw err;
  }
}

// Connect to Filtered Stream
async function connectToTwitterStream() {
  const client = getTwitterClient();
  if (!client) {
    console.error('[Stream] Cannot connect: Bearer Token not configured in .env.');
    return;
  }

  try {
    console.log('[Stream] Connecting to X Filtered Stream...');
    currentStream = await client.v2.searchStream({
      'tweet.fields': ['created_at', 'public_metrics', 'entities', 'referenced_tweets', 'note_tweet'],
      'user.fields': ['profile_image_url', 'name', 'username', 'verified'],
      'expansions': ['author_id']
    });

    // Auto-reconnection settings
    currentStream.autoReconnect = true;
    streamStatus = 'connected';
    console.log('[Stream] Connection established and listening.');

    currentStream.on(ETwitterStreamEvent.Data, (eventData) => {
      // Skip only retweets (reposts) and replies
      if (eventData.data.referenced_tweets && eventData.data.referenced_tweets.some(ref => ['retweeted', 'replied_to'].includes(ref.type))) {
        console.log(`[Stream] Skipping tweet ${eventData.data.id} because it is a retweet or reply.`);
        return;
      }

      // Find author metadata in expansion field
      const author = eventData.includes?.users?.find(user => user.id === eventData.data.author_id);

      const formattedTweet = {
        id: eventData.data.id,
        text: eventData.data.note_tweet?.text || eventData.data.text,
        created_at: eventData.data.created_at,
        public_metrics: eventData.data.public_metrics || { retweet_count: 0, reply_count: 0, like_count: 0 },
        author: author ? {
          name: author.name,
          username: author.username,
          profile_image_url: author.profile_image_url,
          verified: author.verified
        } : {
          name: 'Unknown User',
          username: 'unknown',
          profile_image_url: '',
          verified: false
        }
      };

      handleIncomingTweet(formattedTweet);
    });

    currentStream.on(ETwitterStreamEvent.ConnectionClosed, () => {
      console.warn('[Stream] X stream connection closed.');
      streamStatus = 'disconnected';
    });

    currentStream.on(ETwitterStreamEvent.ConnectionError, (error) => {
      console.error('[Stream] Connection error:', error);
      streamStatus = 'disconnected';
    });

    currentStream.on(ETwitterStreamEvent.ReconnectAttempt, (attempt) => {
      console.log(`[Stream] Reconnect attempt #${attempt}...`);
      streamStatus = 'reconnecting';
    });

  } catch (err) {
    console.error('[Stream] Failed to connect to stream:', err);
    streamStatus = 'disconnected';
    throw err;
  }
}

// Start Stream Operations
async function initStream() {
  const client = getTwitterClient();
  if (client) {
    try {
      await setupStreamRules();
      await connectToTwitterStream();
    } catch (err) {
      console.error('[System] Failed to start real stream.');
    }
  } else {
    console.log('[System] Stream not started because credentials are not configured.');
  }
}

/* =======================================================
   HTTP Routes for Status and Testing
   ======================================================= */

// Get system, database, and Bluesky status
app.get('/api/status', (req, res) => {
  const client = getTwitterClient();
  res.json({
    twitter: {
      status: streamStatus,
      configured: !!client,
      totalTweetsReceived: tweetCount
    },
    bluesky: {
      configured: !!(process.env.BLUESKY_HANDLE && process.env.BLUESKY_APP_PASSWORD),
      handle: process.env.BLUESKY_HANDLE || null,
      sessionActive: !!bskySession
    },
    database: {
      configured: !!process.env.DATABASE_URL
    },
    logFile: LOG_FILE
  });
});

// Trigger dynamic reconnection for Twitter Stream
app.get('/api/connect', async (req, res) => {
  const client = getTwitterClient();
  if (!client) {
    return res.status(400).json({ error: 'TWITTER_BEARER_TOKEN is not configured or invalid in .env.' });
  }

  try {
    if (currentStream) {
      console.log('[System] Closing existing stream to reconnect...');
      currentStream.close();
      currentStream = null;
    }
    await setupStreamRules();
    await connectToTwitterStream();
    res.json({
      message: 'Connection configuration reloaded. Listening to Twitter stream.',
      status: streamStatus
    });
  } catch (err) {
    res.status(500).json({ error: `Connection failed: ${err.message}` });
  }
});

// REST API endpoint to submit, summarize, and publish content to Bluesky
app.post('/api/publish', async (req, res) => {
  const { text } = req.body;

  if (!text || text.trim() === '') {
    return res.status(400).json({ success: false, error: 'Post content cannot be empty.' });
  }

  try {
    console.log('[API] Received new text publication request.');
    
    // 1. Summarize the text using Claude via AIML API
    const summarizedText = await summarizeTweet(text);
    console.log(`[API] Summarized text: ${summarizedText}`);

    // 2. Validate summarized content length (<= 300)
    let postText = summarizedText;
    if (postText.length > 300) {
      console.warn(`[API] Summary length (${postText.length}) exceeds 300. Truncating.`);
      postText = postText.substring(0, 297) + '...';
    }

    // 3. Post to Bluesky
    const bskyResult = await postToBluesky(postText);
    const blueskyUri = bskyResult.uri;
    const blueskyCid = bskyResult.cid;

    // 4. Save to Neon PostgreSQL Database
    const queryText = `
      INSERT INTO user_post_data (post_id, username, tweet_text, summarize_text, post_created_date, post_retrived_date, tweet_url)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING id;
    `;

    const values = [
      blueskyUri, // use Bluesky URI as the post_id
      process.env.BLUESKY_HANDLE || 'web_user',
      text,
      summarizedText,
      new Date(), // post created date
      new Date(), // post retrieved date
      null // No tweet_url for manual publish API
    ];

    const result = await pool.query(queryText, values);
    console.log(`[API] Web submission stored in Neon database successfully. Row ID: ${result.rows[0].id}`);

    res.status(201).json({
      success: true,
      originalText: text,
      summarizedText: summarizedText,
      blueskyUri: blueskyUri,
      blueskyCid: blueskyCid,
      databaseId: result.rows[0].id
    });
  } catch (err) {
    console.error('[API] Publication failed:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// REST API endpoint to retrieve all stored posts
app.get('/api/posts', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM user_post_data ORDER BY post_retrived_date DESC LIMIT 50');
    res.json({
      success: true,
      count: result.rows.length,
      posts: result.rows
    });
  } catch (err) {
    console.error('[API] Failed to fetch posts from database:', err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});


// Start the server
app.listen(PORT, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 Backend server is running on http://localhost:${PORT}`);
  console.log(`📝 Log file location: ${LOG_FILE}`);
  console.log(`======================================================\n`);

  initStream().catch(console.error);
});
