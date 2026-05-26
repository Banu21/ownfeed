# Bluesky Publishing & API Integration Guide

This guide details the integration of Bluesky publishing into the real-time X Filtered Stream Backend. The implementation uses secure, session-based HTTP token caching, validation rules, error handling, retries, and adds Express.js REST API endpoints.

---

## ⚙️ How it Works

1. **Session Caching:** Upon startup or first post, the server logs in to Bluesky using the configured handle and app password. The retrieved `accessJwt` token and account `did` are cached in memory. Subsequent posts use this cached token, preventing credentials from being sent repeatedly.
2. **Session Refresh:** If a post request fails with a session expiration warning (`401 Unauthorized` or `400 Bad Request`), the system automatically clears the cached token, requests a new session token, and retries the post.
3. **Validation:** Every post is strictly validated to be $\le 300$ characters prior to publication to fit Bluesky's limit.
4. **Retry & Backoff:** If a network or API issue occurs, the system retries the publish request up to 3 times using exponential backoff delay.
5. **Dual Posting Channels:**
   - **X Filtered Stream:** Summarized tweets from target users are automatically posted to Bluesky.
   - **REST API:** Developers or client applications can submit arbitrary text to be summarized, validated, published to Bluesky, and stored in the Neon database.

---

## 🛠️ Step-by-Step Integration

### Step 1: Configure Environment Variables

1. Open your `.env` file and append the following credentials:
   ```env
   # Bluesky Configuration
   BLUESKY_HANDLE=ownfeed.bsky.social
   BLUESKY_APP_PASSWORD=kere-iqk4-gtgn-c4mv
   ```

2. Update your `.env.example` file to document the keys:
   ```env
   # Bluesky Configuration
   BLUESKY_HANDLE=your_bluesky_handle_here
   BLUESKY_APP_PASSWORD=your_bluesky_app_password_here
   ```

---

### Step 2: Implement Session Caching & Posting Logic

In [server.js](file:///d:/TwitterPost/server.js), we introduce session management and retry logic utilizing native Node.js `fetch` to keep the application lightweight:

```javascript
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
async function postToBluesky(text, retries = 3) {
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
      const response = await fetch('https://bsky.social/xrpc/com.atproto.repo.createRecord', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.accessJwt}`
        },
        body: JSON.stringify({
          repo: session.did,
          collection: 'app.bsky.feed.post',
          record: {
            $type: 'app.bsky.feed.post',
            text: text,
            createdAt: new Date().toISOString()
          }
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
```

---

### Step 3: Enable JSON Parsing Middleware

In order to parse POST body payloads in Express.js, configure the JSON middleware:

```javascript
const app = express();
app.use(express.json()); // Enable parsing of JSON body payloads
```

---

### Step 4: Integrate into the Stream Listener

Modify `handleIncomingTweet` in `server.js` to automatically post summaries of streaming tweets:

```javascript
  // Post summarized text to Bluesky
  try {
    console.log('[Bluesky] Initiating automated post of summarized text...');
    let postText = summarizedText;
    if (postText.length > 300) {
      console.warn(`[Bluesky] Summarized text length (${postText.length}) exceeds 300. Truncating to fit limit.`);
      postText = postText.substring(0, 297) + '...';
    }
    const bskyResult = await postToBluesky(postText);
    console.log(`[Bluesky] Automated post completed successfully. URI: ${bskyResult.uri}`);
  } catch (err) {
    console.error('[Bluesky] Automated posting failed:', err.message);
  }
```

---

### Step 5: Express REST API Routes

Introduce REST endpoints in `server.js` to enable publishing arbitrary posts and fetching history:

#### 1. `POST /api/publish`
- **Description:** Accepts original text, summarizes it using Claude, validates the character limit, posts it to Bluesky, and logs it to the Neon PostgreSQL database.
- **Request Body:**
  ```json
  {
    "text": "Your long text content that needs to be summarized and posted..."
  }
  ```
- **Response (201 Created):**
  ```json
  {
    "success": true,
    "originalText": "Your long text content...",
    "summarizedText": "Summarized version...",
    "blueskyUri": "at://...",
    "blueskyCid": "bafyre...",
    "databaseId": 3
  }
  ```

#### 2. `GET /api/posts`
- **Description:** Returns the last 50 posts saved to the database (including automated stream logs and web submissions).
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "count": 3,
    "posts": [
      {
        "id": 3,
        "post_id": "at://...",
        "username": "ownfeed.bsky.social",
        "post_created_date": "2026-05-22T17:01:48.660Z",
        "tweet_text": "...",
        "summarize_text": "...",
        "post_retrived_date": "2026-05-22T17:01:48.660Z"
      }
    ]
  }
  ```

#### 3. `GET /api/status` (Updated)
- **Description:** Monitors status across Twitter stream, database, and Bluesky connection.
- **Response (200 OK):**
  ```json
  {
    "twitter": {
      "status": "connected",
      "configured": true,
      "totalTweetsReceived": 0
    },
    "bluesky": {
      "configured": true,
      "handle": "ownfeed.bsky.social",
      "sessionActive": true
    },
    "database": {
      "configured": true
    },
    "logFile": "D:\\TwitterPost\\tweets.log"
  }
  ```

---

## 🔍 Verification & Testing

### 1. Check Syntax
Run Node's syntax checker:
```bash
node --check server.js
```

### 2. Start the Backend Server
Start the development server:
```bash
npm run dev
```

### 3. Test API Endpoint using Node (or Postman)
You can trigger a request to publish content using a simple Node fetch script:
```javascript
fetch('http://localhost:3000/api/publish', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    text: 'This is a test post that will be summarized by Claude and then published to Bluesky.'
  })
})
.then(r => r.json())
.then(console.log);
```

On success, you will receive the JSON response containing the database ID and Bluesky post details.
