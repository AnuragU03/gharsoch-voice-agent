# GharSoch

An AI voice agent that calls property buyers in Hindi, Marathi and English.
It answers questions, searches listings and books site visits, so a broker doesn't have to call every lead by hand.

**Status:** the hosted version is offline. A short demo video is coming.

## How it works

```mermaid
flowchart LR
    A[Buyer speaks] --> B[Silero VAD<br/>detects speech]
    B --> C[Sarvam Saaras<br/>speech to text]
    C --> D[GPT-4o-mini<br/>decides what to do]
    D <--> E[18 tools<br/>search, book, escalate]
    E <--> F[(MongoDB)]
    D --> G[Sarvam Bulbul<br/>text to speech]
    G --> H[Buyer hears the reply]
```

LiveKit carries the audio. The dashboard is a Next.js app, and the voice agent runs as a separate worker.

## The hard problem: the agent that went silent

**What broke.** In a 9-minute call during user testing, the visit was already booked. Then the buyer asked about something we don't sell, and the agent stopped talking for about 3 minutes while they were still on the line.

**Why my safety checks missed it.** The inactivity timer was reset by every state change, such as "thinking" or "listening". The agent was changing state without making any sound, so the timer never ran out.

**What came before it.** Call logs showed the same pattern in other calls: when a search found nothing, the agent kept searching again, 4 to 6 times in one call.

**The fix, in two parts**
1. **Remove the trigger.** After 2 empty searches in a row (or 4 in total), the search tool tells the agent to stop searching and move on.
2. **Add a safety net.** A watchdog now tracks when the agent last *spoke*, not when it last changed state. After 30 seconds of silence it nudges the agent, then says a fixed line, then ends the call.

## Other things that broke

| Problem | Cause | Fix |
|---|---|---|
| "Recording not available" on iPhones | The files were fine, but Safari can't play OGG audio | Record in MP4/AAC instead |
| Long calls were cut off during booking | The call time limit was too short | Raised the limit, and end calls on inactivity instead |

## Run it yourself

You need Node.js 18+, and accounts for MongoDB, LiveKit, OpenAI, Sarvam and Google sign-in.

```bash
git clone https://github.com/AnuragU03/gharsoch-voice-agent.git
cd gharsoch-voice-agent/gharsoch-web
npm install --legacy-peer-deps
# create a .env file with your own keys (names are listed below)
npm run dev            # dashboard, http://localhost:3000
npm run voice:agent    # voice agent, in a second terminal
```

Main keys: `DATABASE_URL`, `NEXTAUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `OPENAI_API_KEY`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `SARVAM_API_KEY`.

## What I would do next

- Measure the delay between the buyer finishing and the agent replying. It isn't measured yet.
- Add tests for the voice agent. Only the lead-matching code has tests today.
- Replace the knowledge-base page, which still shows sample data.

## Credits

Built by Anurag Ugargol with help from AI coding tools. `wipphanp` contributed 7 commits.

Names, phone numbers and call transcripts from testing were removed from this repository and its history.
