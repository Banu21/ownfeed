// Bluesky Integration Module
require('dotenv').config();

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
async function postToBluesky(text, facets = null, reply = null, embed = null, retries = 3) {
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
      if (embed) {
        record.embed = embed;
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

// Download media from url and upload as blob to Bluesky
async function uploadUrlToBluesky(url, mimeType) {
  try {
    console.log(`[Bluesky] Downloading media from: ${url}`);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to download media: ${res.statusText}`);
    }
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    console.log(`[Bluesky] Uploading blob to Bluesky (MIME: ${mimeType}, Size: ${buffer.length} bytes)...`);
    const session = await getBlueskySession();
    const uploadRes = await fetch('https://bsky.social/xrpc/com.atproto.repo.uploadBlob', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.accessJwt}`,
        'Content-Type': mimeType,
        'Content-Length': buffer.length.toString()
      },
      body: buffer
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text();
      throw new Error(`Blob upload failed with status ${uploadRes.status}: ${errText}`);
    }

    const uploadData = await uploadRes.json();
    console.log(`[Bluesky] Blob uploaded successfully. CID: ${uploadData.blob.ref['$link']}`);
    return uploadData.blob; // returns the blob object
  } catch (err) {
    console.error(`[Bluesky] Failed to upload media blob:`, err.message);
    return null;
  }
}

// Check session state for status API
function isSessionActive() {
  return !!bskySession;
}

module.exports = {
  getBlueskySession,
  postToBluesky,
  uploadUrlToBluesky,
  isSessionActive
};
