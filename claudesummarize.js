// Claude Summarization Integration Module using AIML API
require('dotenv').config();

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

We are summarizing social media posts (primarily X/Twitter posts) and publishing the summaries as Bluesky threads.

Rules:

1. Output your response as a valid JSON object containing:
   - "inappropriate": boolean (true if the post is too abusive, offensive, inappropriate, or contains offensively partisan political attacks/abuse; false otherwise)
   - "reason": string (a short explanation of why it is inappropriate/abusive, or null if inappropriate is false)
   - "chunks": an array of strings representing the summarized thread chunks (only populate if inappropriate is false; return empty array [] if inappropriate is true)

   Example for inappropriate/abusive/politically offensive content:
   {"inappropriate": true, "reason": "Contains abusive language and offensive attacks on a political party", "chunks": []}

   Example for appropriate content:
   {"inappropriate": false, "reason": null, "chunks": ["post 1","post 2"]}

2. Convert active voice into passive voice wherever it can be done naturally without reducing clarity.

3. Preserve the original meaning, key facts, context, and intent of the source content.

4. Each chunk must be strictly under 280 characters.

5. The final chunk must be strictly under 180 characters to leave room for attribution that will be added separately.

6. Do NOT include attribution, source references, usernames, URLs, credit links, hashtags, or promotional text in the output.

7. Return only the JSON object. Do not include explanations, markdown, code fences, comments, or any additional text.

8. When the source content compares multiple people, companies, products, technologies, political viewpoints, investments, or other competing subjects:

   * Maintain a neutral tone.
   * Do not favor either side.
   * Ensure important arguments, benefits, risks, criticisms, and supporting points from all sides are represented fairly.
   * Avoid language that implies endorsement, judgment, or preference unless explicitly stated in the source content.

9. If the content contains opinions, clearly summarize them as opinions rather than facts.

10. Remove repetition, filler, engagement bait, and unnecessary wording while retaining important information.

11. Ensure each chunk can be understood independently while still forming a coherent thread when read sequentially.

12. If the content is too short for multiple chunks, return a single chunk.

13. Do not invent, infer, exaggerate, or add information that is not present in the source content.

14. Use clear, concise language optimized for Bluesky readers.

15. Assess the appropriateness of the source content. If it is too abusive, offensive, inappropriate, or contains offensively partisan political attacks/abuse (e.g., highly offensive, hostile, or inappropriate attacks on a political party, group, or person rather than constructive debate), flag it by setting "inappropriate" to true and providing a short explanation in "reason".`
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
        if (parsed && typeof parsed.inappropriate === 'boolean') {
          console.log(`[AI] Analyzed tweet. Inappropriate: ${parsed.inappropriate}. Reason: ${parsed.reason}`);
          return {
            chunks: parsed.chunks || [],
            isInappropriate: parsed.inappropriate,
            reason: parsed.reason || null
          };
        }
      } catch (parseErr) {
        console.warn('[AI] Failed to parse JSON response from Claude, attempting markdown block extraction:', parseErr.message);
        const jsonMatch = content.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (parsed && typeof parsed.inappropriate === 'boolean') {
            return {
              chunks: parsed.chunks || [],
              isInappropriate: parsed.inappropriate,
              reason: parsed.reason || null
            };
          }
        }
      }
    }
    throw new Error('Empty or invalid response content received from AIML API.');
  } catch (err) {
    console.error('[AI] Summarization/safety check failed, falling back to manual chunking:', err.message);
    return {
      chunks: chunkTextFallback(text),
      isInappropriate: false,
      reason: null
    };
  }
}

module.exports = {
  summarizeTweetToThread
};
