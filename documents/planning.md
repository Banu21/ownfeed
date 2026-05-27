# X Filtered Stream Backend - Planning & Testing Guide

This document outlines how the real-time post monitoring system is structured and how to run and test it.

---

## ⚙️ How it Works

1.  **Rules Setup**: On server startup, the backend calls the X (Twitter) API rules endpoint to sync search rules.
    *   It deletes existing rules to prevent duplicates.
    *   It adds a rule to monitor the target accounts: `(from:marionawfal OR from:guydealership OR from:kobeissiletter)`.
2.  **Streaming**: It establishes a persistent HTTP connection to `https://api.twitter.com/2/tweets/search/stream` using the Bearer Token.
3.  **Logging**: Whenever a tweet is posted by one of these users:
    *   The event triggers.
    *   The server formats the tweet details and outputs them to the console.
    *   It appends the tweet payload as a Newline-Delimited JSON entry to `tweets.log`.

---

## 🛠️ Step-by-Step Guide

### Step 1: Start the Backend Server
Run the server using either development or standard start scripts:
```bash
npm run dev
# OR
node server.js
```
You will see output in the terminal indicating the server is running, and confirming whether your `TWITTER_BEARER_TOKEN` was successfully read and connected.

---

### Step 2: Verify the Outputs
Once the stream connects and real tweets are processed:

1.  **Check Server Console**: The terminal running `server.js` will print a formatted log block when a live tweet is received:
    ```
    [LIVE TWEET] --------------------------------------------------
    👤 Author: Mario Nawfal (@marionawfal)
    📅 Posted At: 2026-05-21T17:11:00.000Z
    📝 Text: Sample tweet text...
    📊 Metrics: Likes: 231 | Retweets: 45 | Replies: 12
    🔗 Link: https://x.com/marionawfal/status/...
    -----------------------------------------------------------------
    [System] Tweet saved to D:\TwitterPost\tweets.log
    ```

2.  **Inspect Log File**: Open the [tweets.log](file:///d:/TwitterPost/tweets.log) file in your project directory. You will find the JSON log entry with timestamp metadata.

3.  **Check Stream Status API**: Navigate to `http://localhost:3000/api/status` in your browser. It will return a JSON payload with the current connection state and total tweets received:
    ```json
    {
      "status": "connected",
      "configured": true,
      "totalTweetsReceived": 1,
      "logFile": "D:\\TwitterPost\\tweets.log"
    }
    ```
