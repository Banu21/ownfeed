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

module.exports = {
  summarizeTweetToThread
};
