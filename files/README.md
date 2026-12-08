# 🛡️ SENTIFY - AI Smart Chat Assistant

A Chrome extension that works as a real-time "safety and emotional filter" for Facebook Messenger (web). It watches your 1-on-1 conversations, detects scam attempts and emotionally sensitive moments, and suggests how to reply before you hit send.

Built as a 3-month student project.

## Features

- **Scam detection:** Flags suspicious behavior from the other person, such as urgent requests for large amounts of money, avoiding calls/video, unknown links or `.apk` files, and OTP requests.
- **Sentiment & intent analysis:** Recognizes when the other person is angry, putting you in an awkward spot, or genuinely sad, and explains the emotion behind their words.
- **Smart reply suggestions:** Shows a popup with a short analysis and 3 ready-to-use replies. Pick one and it is copied to your clipboard.
- **Sensitive data masking:** Phone numbers, ID numbers, bank account numbers, and passwords are replaced with placeholders (e.g. `[SỐ_ĐIỆN_THOẠI]`) before anything is sent for analysis.
- **Snooze:** Tick "Don't show warnings for 1 hour" to pause alerts.
- **Quiet by default:** Normal chats (jokes, small payments, venting about a third person) produce no popup. Group chats are ignored.

## How it works

1. `content.js` scans the open Messenger chat and collects new messages.
2. After every 5 new messages, the recent conversation is sent to `background.js`.
3. `masker.js` hides sensitive data, then `background.js` calls the Gemini API (with automatic fallback between several models).
4. If the result is a warning (type 1-3), `overlay.js` shows the popup (styled in `overlay.css`) with a sound alert.

| alert_type | Meaning                         |
| ---------- | ------------------------------- |
| 0          | Normal, no popup                |
| 1          | Possible scam                   |
| 2          | Tense or awkward situation      |
| 3          | The other person is sad or hurt |

## Tech Stack

- JavaScript, HTML/CSS, Chrome Extension (Manifest V3)
- Google Gemini API (JSON-structured prompting)
- Shadow DOM for the popup, so Messenger's CSS cannot break it

## Installation

1. Clone or download this repository.
2. Get a Gemini API key from [Google AI Studio](https://aistudio.google.com/).
3. Open `config.js` and paste your key:
   ```js
   const GEMINI_API_KEY = "YOUR_KEY_HERE";
   ```
4. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the project folder.
5. Open [messenger.com](https://www.messenger.com), refresh the page, and start chatting.

> ⚠️ Never commit your real API key. Keep `config.js` in `.gitignore`.

## Project Structure

```
├── manifest.json      # Extension configuration
├── background.js      # Service worker: calls Gemini, parses the result
├── content.js         # Scans Messenger and batches new messages
├── masker.js          # Masks phone, ID, bank account, password
├── overlay.js         # Popup logic, snooze, copy-to-clipboard
├── overlay.css        # Popup styling
├── config.js          # Gemini API key (do not commit)
└── popupsound.wav     # Alert sound
```

## Privacy

Message text is **not** processed locally. Recent messages (after masking sensitive data) are sent to the Google Gemini API for analysis. Do not use this extension if you are not comfortable with that.

## Limitations

- Supports Messenger web only (messenger.com), 1-on-1 chats only.
- The API key is stored inside the extension, so this version is intended for personal or educational use.
