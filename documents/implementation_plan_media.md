# Implementation Plan - Rich Media Support (Images, Videos, GIFs) from X to Bluesky & Neon

This plan details how we will retrieve all media attachments (photos, videos, and animated GIFs) from live X (Twitter) stream posts, save their details in the Neon PostgreSQL database under a new `media` JSONB column, and automatically download and upload these media attachments to Bluesky as rich post embeds.

---

## Proposed Changes

### [Component: Express Server & Stream Client]

#### [MODIFY] [server.js](file:///d:/TwitterPost/server.js)

1. **Update X Stream API Request Fields:**
   Update `connectToTwitterStream` to request media expansions and fields:
   * Add `'attachments'` to `tweet.fields`.
   * Add `'attachments.media_keys'` to `expansions`.
   * Add `media.fields` with `['url', 'preview_image_url', 'type', 'media_key', 'variants', 'width', 'height', 'alt_text']`.

2. **Extract Media Details from Incoming Tweets:**
   In the stream `Data` event handler:
   * Map `eventData.data.attachments?.media_keys` to the corresponding objects in `eventData.includes?.media`.
   * For images: Extract the `url`, dimensions, and `alt_text`.
   * For videos and animated GIFs: Find the best quality MP4 file from `variants` (sorting by bitrate descending), and extract the URL, `preview_image_url`, dimensions, and `alt_text`.
   * Store these details in `formattedTweet.media` as an array of objects.

3. **Store Media in Neon Database:**
   * Update the INSERT query inside `handleIncomingTweet` to save `formattedTweet.media` (serialized as JSON) into the newly added `media` column of `user_post_data`.
   * Update the INSERT query in `/api/publish` to insert `null` or `[]` for manual publications (which lack media).

4. **Implement Media Blob Downloader & Bluesky Uploader:**
   * Implement a helper function `uploadUrlToBluesky(url, mimeType)` that:
     * Downloads the media binary data from X using native `fetch`.
     * Sends a `POST` request with the binary payload to `https://bsky.social/xrpc/com.atproto.repo.uploadBlob` using the cached session token.
     * Returns the uploaded blob descriptor (which contains the CID and content details).

5. **Construct Bluesky Post Embeds:**
   * Update `postToBluesky(text, facets, reply, embed, retries)` to accept an optional `embed` parameter and include it in the published record.
   * In `handleIncomingTweet`, construct the media `embed` object for the first post of the Bluesky thread:
     * **If a video/GIF is present:** Download and upload the MP4 variant. Construct an `app.bsky.embed.video` embed, passing the uploaded blob, `aspectRatio` (width and height), and `alt`.
     * **If only photos are present:** Download and upload up to 4 images. Construct an `app.bsky.embed.images` embed, passing the array of uploaded image blobs and their respective `alt` texts.
     * Attach the resulting `embed` to the root (first) post of the thread.

---

## Verification Plan

### Automated / Integration Tests
* Run `node --check server.js` to verify syntax correctness.

### Manual Verification
* Start the server using `npm run dev`.
* Since we cannot force a live tweet to occur instantly on command, we can run a mock test script that triggers `handleIncomingTweet` with a mocked tweet containing image and video attachments to verify:
  1. Correct extraction of variants and media keys.
  2. Successful database insertion of the `media` JSON array.
  3. Successful downloading of the media files.
  4. Successful uploading of the media blobs to Bluesky.
  5. Correct thread generation on Bluesky with the first post containing the embedded image carousel or video player.
