# Credit Source X User on Bluesky & Save Tweet URL in Neon

This plan describes how we will add credits in the Bluesky posts for source X (Twitter) users, ensure posts respect the 300-character limit by truncating summaries appropriately, and save the formed tweet URLs in the new `tweet_url` column in the Neon database.

## User Review Required

> [!IMPORTANT]
> **Post Length Limit Mitigation:** When credit details are appended to the Bluesky post, they occupy around 90-100 characters. To prevent failures when posting to Bluesky, the summarized text will be dynamically truncated to fit the remaining character budget (e.g. 300 minus the credit string length) before publishing.

## Open Questions

None at this stage, as the database column `tweet_url` is already present in the database, and the required format for both the credit text and the database column are clearly specified.

---

## Proposed Changes

### [Backend Server]

#### [MODIFY] [server.js](file:///d:/TwitterPost/server.js)

- Update `handleIncomingTweet` to:
  1. Construct the `tweetUrl` dynamically using `https://x.com/${formattedTweet.author.username}/status/${formattedTweet.id}`.
  2. Format the Bluesky credit block:
     ```
     Source: @username on X
     Original Post:
     https://x.com/username/status/TWEET_ID
     ```
  3. Prepend two newlines to separate the summary from the credit block.
  4. Truncate the Claude summary so the total post length (summary + separator + credit block) does not exceed 300 characters.
  5. Include `tweet_url` in the database insert query and pass `tweetUrl` in the values array.
- Update `app.post('/api/publish')` to:
  1. Add `tweet_url` to the query fields.
  2. Pass `null` for `tweet_url` in the database insertion since manual API submissions do not correspond to an original X post.

---

## Verification Plan

### Automated Tests
- Run `node --check server.js` to ensure syntax is correct.
- Start the server using `npm run dev` and ensure connection to the database.

### Manual Verification
- We can call the `/api/posts` endpoint to verify that returned database entries support the new schema.
- We will trigger `/api/publish` manually to verify it successfully inserts posts with a `null` `tweet_url` value.
- Since we cannot easily control incoming live tweets during local development without waiting for specific users to post, we can write a temporary mock script in the `scratch/` folder to run `handleIncomingTweet` with a dummy tweet payload and verify that:
  - The generated Bluesky post text matches the requested credit format.
  - The Neon database row is correctly inserted with the exact `tweet_url`.
  - The database records can be queried successfully.
