# Evenly

Log a shared bill once. Each friend privately sees their own share, pays by UPI and says so; the payer confirms. Nothing to install from an app store, and Evenly never touches the money. People who use it often can add it to their phone's home screen.

**Live:** https://evenly-dnfr.onrender.com. It runs on Render's free plan, so after 15 minutes without visitors the next visit takes about a minute to load.

## Run it on this computer

Double-click `start-evenly.cmd`, then open http://localhost:3000.

Without `DATABASE_URL` in `.env`, data is kept in `data/`. Delete that folder to start again. With `DATABASE_URL` set, Evenly uses that database instead. If it is the live one, anything made here shows up on the live site, so add your own phone number to `EXCLUDED_PHONES`. Groups made only by excluded numbers never count in the scoreboard.

With Node.js 22.9 or later installed, you can also use `npm ci`, `npm start` and `npm test`.

## Settings

Copy `.env.example` to `.env`. Every setting is explained there. With no AI key, bills are typed in by hand.

The live site reads bills with Groq (`AI_PROVIDER=groq`), because it has a free plan. Claude is the default when `AI_PROVIDER` is empty; Gemini and OpenAI work too.

Try the bill reader on real photos with `npm run try-scan -- bill1.jpg bill2.jpg`. Each photo is one call to the AI service, which counts against its limits or costs money.

## What is where

| Folder | What it does |
| --- | --- |
| `public/` | The screens. `split.js` is the split maths, used by both the browser and the server. |
| `public/install.js`, `manifest.webmanifest`, `icon-*.png` | Adding Evenly to a phone's home screen, with its own icon |
| `server/app.js` | Pages, the API and who may see what |
| `server/ai.js` | Reading a bill photo with Claude, Gemini, OpenAI or Groq |
| `server/reminders.js` | Private reminders: 12 hours and day 3, at most two, never at night |
| `server/metrics.js` | The three scoreboard numbers |
| `netlify/functions/` | Runs the API and the reminders on Netlify. Not used on Render. |
| `test/` | Automated tests |

## How it is online

- **Website:** Render, in Singapore. Render reads `render.yaml`, and every push to `main` goes live by itself in about two minutes.
- **Database:** Postgres on Neon, also in Singapore, so the two are close together.
- **Settings on Render:** `DATABASE_URL`, `AI_PROVIDER=groq` and `GROQ_API_KEY`. Render makes up `APP_SECRET` and `ADMIN_KEY`; the admin key for the scoreboard at `/admin` is on the service's Environment page.

Netlify was tried first and dropped: the app ran in the US, far from the database, and was slow. `netlify.toml` and `netlify/functions/` are kept in case they are needed.

Full steps are in `01-Live-App-Link.docx`, in the project's Step 5 documents (not in this repository).
