# Evenly

Log a shared bill once. Each friend privately sees their own share, pays by UPI and says so; the payer confirms. Nothing to install, and Evenly never touches the money.

## Run it on this computer

Double-click `start-evenly.cmd`, then open http://localhost:3000. Data is kept in `data/`. Delete that folder to start again.

With Node.js 22.9 or later installed, you can also use `npm ci`, `npm start` and `npm test`.

## Settings

Copy `.env.example` to `.env`. Every setting is explained there. With no AI key, bills are typed in by hand.

Try the bill reader on real photos with `npm run try-scan -- bill1.jpg bill2.jpg` (each photo is one paid call).

## What is where

| Folder | What it does |
| --- | --- |
| `public/` | The screens. `split.js` is the split maths, used by both the browser and the server. |
| `server/app.js` | Pages, the API and who may see what |
| `server/ai.js` | Reading a bill photo with Claude, Gemini, OpenAI or Groq |
| `server/reminders.js` | Private reminders: 12 hours and day 3, at most two, never at night |
| `server/metrics.js` | The three scoreboard numbers |
| `netlify/functions/` | Runs the API and the reminders on Netlify. Not used on Render. |
| `test/` | Automated tests |

## Put it online

The steps are in `Document/01-Live-App-Link.docx`. In short: a Postgres database, this folder in a GitHub repository, and one host. Netlify reads `netlify.toml`; Render reads `render.yaml`.
