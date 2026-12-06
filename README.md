# Dedham

Plan an in-person get-together from a chat with your AI assistant, and meet somewhere fair for everyone.

This is a **prototype**, shared to get feedback on the experience. It runs at **https://dedham-oq2p.onrender.com**.

## Try it

### As the organiser

1. Add Dedham to your assistant. The easiest way is the **Add Dedham to your assistant** button on [the home page](https://dedham-oq2p.onrender.com): it shows the steps for Claude, ChatGPT, Claude Code, Cursor, VS Code and more. Or do it by hand in your favorite agent. For example, in the Claude app go to **Settings → Connectors → Add custom connector** and paste `https://dedham-oq2p.onrender.com/mcp`.
2. Ask for a meetup in your own words: _"Plan coffee with Sara and Dev next Tuesday afternoon"_ or _"Set up breakfast with Efe on Friday at 8"_. If you say what kind of place you want, the assistant passes it along.
3. Share the link it gives you in your group chat.
4. Open the link yourself, tap your name and add where you're starting from. If you'd rather tell the assistant your starting point, that works too, but then your name can't be tapped on the page, so you'd manage the meetup only through the assistant.
5. Once everyone's in, you see what each guest thinks of the proposed place. You can confirm it, offer another place, change the time or cancel. You can do this on the page, or ask your assistant.

### As a guest

1. Open the link you were sent and tap your name.
2. Say where you're coming from. Type a town or address, or use the location button. Only you see it.
3. A venue will appear on the page once other attendees have provided their starting locations.

Optionally, when the place appears, give it a 👍 or 👎. With a 👎 you can suggest somewhere else and leave a note for the organiser.

The page updates by itself as others respond, so you don't need to refresh.

## Prototype limits

- **No sign-in.** Anyone with a meetup link can tap any name nobody has taken yet, so share links only with the people invited.
- **No MCP authorization.** The connector URL is open: anyone who has it can add Dedham to their assistant and create meetups. OAuth for the assistant side comes after the prototype.
- **One device per person.** Your name stays with the browser you tapped it on. "Not me" frees it.
- **US places only, and every trip is timed by car.** Choosing transit, walking or cycling was left out because it let people pull the place towards themselves.
- **Places come from Google** and are picked by travel time, not by rating or price.
- **Demo data may disappear.** The database is on a free plan that expires on 28 December 2026.

## How it works

- **The assistant side** is an MCP server at `/mcp` with four tools: `create_meetup`, `get_meetup`, `update_meetup` (offer another place, change the time, confirm, or set the kind of place) and `delete_meetup` (cancel).
- **The shared page** at `/m/<token>` is one link for everyone. People pick their name, give a starting point, then RSVP and vote on the place.
- **Fairness:** once everyone's in, it searches Google Places around the middle of the group and times everyone's trip by car to about ten places. The place with the shortest longest trip is proposed. Others whose longest trip is close to that one (within 15 minutes, or 30 for places matching the requested kind) can be offered instead.
- **Privacy:** nobody sees anyone else's starting point or travel time, including the organiser and their assistant.
- **One state, three surfaces:** the page, `GET /m/<token>/state` and the MCP tools all read the same viewer-scoped meetup state (`app/services/meetup_state.ts`).
- **Tool explorer:** `/explorer` calls each MCP tool by hand and shows the response.

**Design docs:** the use cases, technical design and execution plan the prototype was built from are in [docs/](docs/README.md).

**Stack:** AdonisJS 7 (TypeScript), Edge templates with Alpine.js, Postgres with PostGIS, Google Maps Platform, Japa and Playwright for tests. It runs on Render.

## Run it locally

You need Node 24 or later, and Postgres with PostGIS.

```sh
npm install
cp .env.example .env
node ace generate:key          # fills APP_KEY
createdb dedham                # or match DATABASE_URL in .env
node ace migration:run
npm run dev                    # http://localhost:3333
```

Without a Google key the app uses a fake maps provider, with a few demo towns and made-up places. For real places:

- Set `GEO_PROVIDER=google` and `GOOGLE_MAPS_API_KEY` to a server key with Places API (New), Geocoding API and Routes API enabled.
- For the embedded map, also set `GOOGLE_MAPS_EMBED_KEY`. This must be a **separate** browser key, restricted to the Maps Embed API and your site's address, because it's visible in the page.

Google calls are kept to each API's cheapest tier on purpose.

To try the assistant side locally, open the tool explorer at `http://localhost:3333/explorer`.

## Tests

```sh
npm run lint && npm run typecheck
node ace test unit functional
node ace test browser          # needs Chromium: npx playwright install chromium
```

The tests use a separate database (`.env.test`) and always use the fake maps provider. CI runs everything on each push to `main`, and Render deploys only after CI passes.

## Deploy

`render.yaml` describes the Render setup: a web service, Postgres, and the environment variables. Secrets (`APP_URL`, `GOOGLE_MAPS_API_KEY`, `GOOGLE_MAPS_EMBED_KEY`) are set in the Render dashboard. Migrations run when the server starts.
