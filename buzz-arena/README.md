# English Buzz! · P6 English Elite Class

This folder is a GitHub source backup of the English Buzz classroom game. Teachers choose from 20 questions in Spelling, Pronunciation, Grammar, Parts of speech and Proofreading, with 100, 200, 300 and 400 point questions in each category.

[Open the currently hosted game](https://english-elite-buzz-arena-mo.momangyee.chatgpt.site).

The hosted game currently has private, owner-only access. This source backup does not change that access. Additional devices need access to the hosted site before they can join.

## Run a lesson

1. On the teacher computer, select **Host a game**. Keep that browser tab; it holds the host access key.
2. Select **Join game** and share the join link or six-digit room code. Each group uses one tablet and selects its group.
3. Choose a category and value. Teams discuss and write their answers before the teacher selects **Open buzzers**.
4. The first buzz accepted by the server locks the question. Select **Correct!** to award the displayed value, or **Wrong** to let eligible groups try again. No points are deducted.
5. **Show answer** reveals the answer to the screen and tablets. **Finish question** returns to the board.

**Teams & rules** changes names, selects three or four groups, or releases a group for a replacement tablet. **New match** resets questions and scores after confirmation. Rooms expire after 24 hours. Both teacher and tablets need an internet connection. Keyboard 1–4 provides teacher backup buzzers.

## Hosting and development

The multiplayer game needs a server and a Cloudflare D1 database. GitHub stores these source files; GitHub Pages cannot run its `/api/rooms` endpoints or database. Opening `ui/index.html` directly will not run a complete game.

The interface is in `ui/`, shared rules and API are in `lib/`, and `worker/index.ts` serves the game and handles API requests. `db/schema.ts` and `drizzle/` define the database schema and migration. This source includes the Vinext/Sites integration and its local preview helpers.

The exported `.openai/hosting.json` contains only generic database settings and is not connected to the original Sites project. No database contents, environment files, deployment credentials or generated builds are included.

For local development, install Node.js 22.13 or newer and the package-manager version declared in `package.json`, then run `pnpm install` and `pnpm build`. The build uses a placeholder D1 database ID for local preview. Apply the migration to the local database before starting the preview:

```sh
pnpm exec wrangler d1 execute site-creator-d1 --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_first_celestials.sql
pnpm start -- --port 5193
```

Deploying under another hosting account requires configuring a real Cloudflare D1 database, applying the migration there, and configuring the Worker deployment for that account. The generated placeholder database ID is not a production database.

Run the API and rules tests without installing dependencies:

```sh
node --test tests/buzz-api.test.mjs
```

With the built local server running, `node tests/http-smoke.mjs` checks HTTP behavior and creates a temporary test room. See that script for its preview URL setting.
