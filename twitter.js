const express = require('express');
const dotenv = require('dotenv');
const fs = require('fs');
const path = require('path');
const { TwitterApi, ETwitterStreamEvent } = require('twitter-api-v2');

// Import modular helper functions
const { postToBluesky, uploadUrlToBluesky } = require('./bluesky');
const { summarizeTweetToThread } = require('./claudesummarize');
const { getActiveUsernames, insertTweetPost } = require('./database');

// Load environment variables
dotenv.config();

const app = express();
app.use(express.json()); // Enable parsing of JSON body payloads

const PORT = process.env.PORT || 3000;
const LOG_FILE = path.join(__dirname, 'tweets.log');

app.get('/health', (req, res) => res.json({ status: 'ok', stream: streamStatus }));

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

  // Summarize and analyze the text using Claude via AIML API
  const analysis = await summarizeTweetToThread(formattedTweet.text, formattedTweet.author.username, tweetUrl);
  
  if (analysis.isInappropriate) {
    console.warn(`[System] Tweet by @${formattedTweet.author.username} was cancelled. Reason: ${analysis.reason}`);
    
    // Insert into database with a CANCELLED status label so there's an audit trail
    try {
      const combinedSummary = `[CANCELLED - Inappropriate: ${analysis.reason}]`;
      const dbRowId = await insertTweetPost(formattedTweet, combinedSummary, tweetUrl);
      console.log(`[Database] Cancelled tweet record stored in Neon. Row ID: ${dbRowId}`);
    } catch (err) {
      console.error('[Database] Failed to insert cancelled tweet record into Neon:', err.message);
    }
    return; // Cancel Bluesky posting
  }

  const chunks = analysis.chunks;
  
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
  try {
    const dbRowId = await insertTweetPost(formattedTweet, combinedSummary, tweetUrl);
    console.log(`[Database] Tweet stored in Neon successfully. Row ID: ${dbRowId}`);
  } catch (err) {
    console.error('[Database] Failed to insert tweet into Neon:', err.message);
  }

  // Post summarized thread to Bluesky in a loop
  try {
    console.log('[Bluesky] Initiating automated thread posting...');
    let rootPost = null;
    let parentPost = null;

    // Resolve media embeds for the first post in the thread
    let embed = null;
    if (formattedTweet.media && formattedTweet.media.length > 0) {
      const videoMedia = formattedTweet.media.find(m => m.type === 'video' || m.type === 'animated_gif');
      if (videoMedia) {
        console.log(`[Bluesky] Found video/gif media: ${videoMedia.url}`);
        const blob = await uploadUrlToBluesky(videoMedia.url, 'video/mp4');
        if (blob) {
          embed = {
            $type: 'app.bsky.embed.video',
            video: blob,
            alt: videoMedia.alt_text || 'Video from X'
          };
          if (videoMedia.width && videoMedia.height) {
            embed.aspectRatio = {
              width: parseInt(videoMedia.width, 10),
              height: parseInt(videoMedia.height, 10)
            };
          }
        }
      } else {
        const photos = formattedTweet.media.filter(m => m.type === 'photo');
        if (photos.length > 0) {
          console.log(`[Bluesky] Found ${photos.length} image media items.`);
          const imageBlobs = [];
          for (const photo of photos.slice(0, 4)) {
            let mimeType = 'image/jpeg';
            if (photo.url.includes('.png') || photo.url.includes('format=png')) {
              mimeType = 'image/png';
            } else if (photo.url.includes('.gif') || photo.url.includes('format=gif')) {
              mimeType = 'image/gif';
            } else if (photo.url.includes('.webp') || photo.url.includes('format=webp')) {
              mimeType = 'image/webp';
            }
            
            const blob = await uploadUrlToBluesky(photo.url, mimeType);
            if (blob) {
              imageBlobs.push({
                image: blob,
                alt: photo.alt_text || 'Image from X'
              });
            }
          }
          if (imageBlobs.length > 0) {
            embed = {
              $type: 'app.bsky.embed.images',
              images: imageBlobs
            };
          }
        }
      }
    }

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

      // Attach the embed only to the first post of the thread
      const currentEmbed = i === 0 ? embed : null;

      console.log(`[Bluesky] Posting thread chunk ${i + 1}/${chunks.length}...`);
      const bskyResult = await postToBluesky(chunkText, facets, reply, currentEmbed);
      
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

  let usernames = [];
  try {
    console.log('[Stream] Fetching active users from database user_list table...');
    usernames = await getActiveUsernames();
  } catch (dbErr) {
    console.error('[Database] Failed to fetch active users from user_list:', dbErr.message);
    throw dbErr;
  }

  if (usernames.length === 0) {
    console.warn('[Stream] No active users found in database user_list table. Skipping stream rule synchronization.');
    return;
  }

  const ruleValue = usernames.map(u => `from:${u}`).join(' OR ');
  const rules = [
    { value: `(${ruleValue})`, tag: 'tracked_users' }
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
    console.log(`[Stream] Creating rules for: ${usernames.join(', ')}...`);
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
      'tweet.fields': ['created_at', 'public_metrics', 'entities', 'referenced_tweets', 'note_tweet', 'attachments'],
      'user.fields': ['profile_image_url', 'name', 'username', 'verified'],
      'expansions': ['author_id', 'attachments.media_keys'],
      'media.fields': ['url', 'preview_image_url', 'type', 'media_key', 'variants', 'width', 'height', 'alt_text', 'duration_ms']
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

      // Extract media attachments
      const mediaKeys = eventData.data.attachments?.media_keys || [];
      const mediaObjects = eventData.includes?.media || [];
      const media = mediaKeys.map(key => {
        const mediaObj = mediaObjects.find(m => m.media_key === key);
        if (!mediaObj) return null;

        // Skip video if it is longer than 3 minutes (180,000 ms)
        if ((mediaObj.type === 'video' || mediaObj.type === 'animated_gif') && mediaObj.duration_ms > 180000) {
          console.log(`[Stream] Omitting video from tweet ${eventData.data.id} because its duration (${mediaObj.duration_ms} ms) exceeds 3 minutes.`);
          return null;
        }

        let url = mediaObj.url;
        if ((mediaObj.type === 'video' || mediaObj.type === 'animated_gif') && mediaObj.variants) {
          const mp4Variants = mediaObj.variants.filter(v => v.content_type === 'video/mp4');
          if (mp4Variants.length > 0) {
            // Sort by bitrate descending to get highest quality
            mp4Variants.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
            url = mp4Variants[0].url;
          }
        }

        return {
          media_key: mediaObj.media_key,
          type: mediaObj.type,
          url: url,
          preview_image_url: mediaObj.preview_image_url || null,
          width: mediaObj.width || null,
          height: mediaObj.height || null,
          alt_text: mediaObj.alt_text || '',
          duration_ms: mediaObj.duration_ms || null
        };
      }).filter(Boolean);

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
        },
        media: media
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




// Start the server
app.listen(PORT, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 Backend server is running on http://localhost:${PORT}`);
  console.log(`📝 Log file location: ${LOG_FILE}`);
  console.log(`======================================================\n`);

  initStream().catch(console.error);
});
