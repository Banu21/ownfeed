# Real-Time X (Twitter) Post Streamer using Express.js

This implementation plan details the steps to build a real-time Express.js backend that connects to the X (Twitter) API v2 Filtered Stream to listen for posts from specific users (`marionawfal`, `guydealership`, and `kobeissiletter`).

To elevate this application, we will build a premium real-time dashboard frontend using WebSockets (via `socket.io`) and vanilla CSS with a glassmorphic dark-theme design. This dashboard will show:
- Connection status in real-time (Connected, Disconnected, Reconnecting).
- Live incoming tweets with rich user avatars, metrics (likes, retweets), and direct links.
- Interactive toggle controls and stream stats.

---

## User Review Required

> [!IMPORTANT]
> **X API Tier Access Required:** The Filtered Stream API (`/2/tweets/search/stream`) is available under specific X Developer Tiers (such as **Basic** or **Pro**). The **Free** tier only allows posting tweets and does not support search streams. Please ensure your API credentials belong to a tier that has access to the v2 Filtered Stream.

> [!NOTE]
> **Bearer Token Usage:** The Filtered Stream API v2 uses application-only authentication. Only the `Bearer Token` is required to connect to the stream and update stream rules. The API Key and API Secret are useful for OAuth 1.0a (user context), but for streaming, the Bearer Token is the primary token required.

---

## Proposed Architecture

```mermaid
graph TD
    A[X API v2 Filtered Stream] -->|Chunked HTTP Stream| B[Express.js Server]
    B -->|Parse & Enrich Tweet| C[Socket.io Server]
    C -->|Real-Time Broadcast| D[HTML5 Dashboard Frontend]
    D -->|Request Current Status| B
```

### File Structure
```
d:\TwitterPost/
├── .env                  # Environment configuration (Bearer Token, Port)
├── .env.example          # Environment variables template
├── package.json          # Dependency definition
├── server.js             # Main server entry point (Express, Socket.io, Stream Client)
├── planning.md           # Step-by-step guide (User copy)
└── public/
    ├── index.html        # Glassmorphic real-time dashboard UI
    └── index.css         # Styling for the UI (harmonious dark theme)
```

---

## Proposed Changes

### [Component: Configuration]

#### [NEW] [.env](file:///d:/TwitterPost/.env)
Contains the secrets.

#### [NEW] [.env.example](file:///d:/TwitterPost/.env.example)
A template configuration file to guide environment setup.

### [Component: Express Backend]

#### [NEW] [package.json](file:///d:/TwitterPost/package.json)
Configures dependencies: `express`, `dotenv`, `twitter-api-v2`, `socket.io`, `cors`, and `nodemon` for development.

#### [NEW] [server.js](file:///d:/TwitterPost/server.js)
Contains:
1. Express application and Socket.io server initialization.
2. Twitter stream client using `twitter-api-v2`.
3. Auto-reconnection and event logging.
4. Stream rules sync: deletes previous rules and adds the rule:
   `(from:marionawfal OR from:guydealership OR from:kobeissiletter)`
5. Enriches tweets with author information using expansion options.

### [Component: Frontend Dashboard]

#### [NEW] [public/index.html](file:///d:/TwitterPost/public/index.html)
A modern, glassmorphic single-page web app to display live stream data and status via Socket.io.

#### [NEW] [public/index.css](file:///d:/TwitterPost/public/index.css)
CSS using curated colors (dark slate blues, glowing emerald for status, subtle neon blues), modern typography, and smooth transitions.

---

## Step-by-Step Implementation Flow

### Phase 1: Setup and Initialization
1. Create `package.json` with required dependencies.
2. Create `.env` and `.env.example` configurations.
3. Install dependencies using `npm install`.

### Phase 2: Building the Stream & Server Logic
1. Build `server.js`.
2. Connect to the X Filtered Stream.
3. Manage Filtered Stream rules.
4. Enrich the payload with `tweet.fields` and `user.fields` to display username, user avatar, and time of posting.

### Phase 3: Building the Live Dashboard UI
1. Create a `public/` directory.
2. Design `public/index.html` with clean semantics and Socket.io integration.
3. Design `public/index.css` for a beautiful, responsive dark mode.

---

## Verification Plan

### Automated/Local Tests
1. Start the server:
   ```bash
   npm run dev
   ```
2. Verify connection success or specific API errors in the server terminal logs.
3. Open `http://localhost:3000` in the browser and verify Socket.io connects successfully.

### Manual Verification
- Simulate tweets by mocking data in `server.js` to verify frontend rendering (if no new tweets are posted by these specific accounts during testing).
- Check the console logs for reconnects and status codes.
