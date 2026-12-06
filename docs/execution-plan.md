# Meetup Agent – Prototype Execution Plan

Nov 28, 2026 · @Ahmed Abdalla

The prototype is five slices, each ending in a demo of the next step of a three-person meetup, from a chat message to the day of the meetup.

## Approach

Each slice enables one step of the customer experience and ends with something new to demo in production. Slices run in order, because each step of the journey starts where the last one ended.

**The example meetup.** Ahmed (organiser) plans coffee with Sara and Dev from a group chat. Ahmed starts in North Attleboro, Sara in Cambridge and Dev in Providence; every trip is timed by car (see Open problem: travel modes).

**Rules for every slice:**

- Migrations add only the tables and columns that slice's demo needs.
- Everything runs inside the request: no job queue, no scheduled work.
- No identity verification: an attendee taps their name on the shared page and a cookie remembers the choice. Fine for demos; don't share links publicly.
- One privacy rule stays because it shapes the experience: nobody sees another attendee's starting point or travel time.
- Tests ship with each slice; Google calls are faked in tests. CI must pass before the slice deploys.

## Slice tracker

| Slice | Demo at the end | Migration | Status |
| --- | --- | --- | --- |
| 1 – Start a meetup from the assistant | Ahmed asks his assistant to plan coffee with Sara and Dev and gets a link; the link opens a page showing the meetup | meetups, attendees (replaces the starter's users table) | Done |
| 2 – Everyone says where they're coming from | Sara and Dev tap their names and add a starting point; the page shows "Waiting for Dev", then "Everyone's in" | starting point on attendees (and a travel mode that always holds driving) | Done |
| 3 – The page proposes a place | When the last starting point arrives, the page shows a place of the meetup's kind, the time, a reason and the viewer's own trip time | venue\_candidates | Done |
| 4 – Everyone agrees, or asks for something else | Dev gives the place a thumbs down and suggests another; Ahmed offers it from the page; Sara and Dev give it a thumbs up; the page and the assistant say Confirmed | vote, comment and claim time on attendees; selected venue and venue preference on meetups; details, preference match and suggested by on venue\_candidates | Done |
| 5 – The plan holds until the meetup | Ahmed moves it to 5pm from his assistant; everyone votes again; after the meetup time the page says it has ended | none | Done |

## Slice details

### Slice 1 – Start a meetup from the assistant

**CX step:** the organiser turns "let's get coffee next week" into a shareable link without leaving his assistant.

- /mcp endpoint with two tools: create\_meetup (title, invitee names, a time or rough window) and get\_meetup (status and who has responded). By Slice 5 there are four: create, get, update and delete.
- At first a long random secret in the connector URL (/mcp/\<secret>) stood in for organiser sign-in. It was removed on 2026-11-30 to share the prototype: the endpoint is now /mcp and open to anyone until MCP authorization arrives (see Cut for now).
- The shared page at /m/\<token> shows the title, time or window, and each attendee's name with "hasn't responded yet".
- Remove the starter's signup, login and users table.

**Migration:** meetups (link token, title, intent, start time or window, status) and attendees (meetup, name, organiser or guest).

**Demo:** in a connected assistant, "plan coffee with Sara and Dev next Tuesday afternoon" returns a link; opening it shows the meetup with three names.

### Slice 2 – Everyone says where they're coming from

**CX step:** each guest adds a starting point in seconds, without seeing anyone else's.

- Tap your name on the page; a cookie remembers who you are on that device.
- Starting point by address search with autocomplete or by current location, in one keyboard-friendly field with a location button. Travel modes were dropped (see Open problem: travel modes).
- The organiser's starting point can come in through create\_meetup; without it, the organiser taps their own name on the same shared link, like everyone else.
- The page shows who is still to respond ("Waiting for Dev") and "Everyone's in" when all three have.

**Migration:** on attendees: starting point (latitude, longitude, a town-level label), travel mode (always driving for now), responded at.

**Demo:** Sara and Dev each open the link on their phones, add a starting point, and watch the waiting list empty.

### Slice 3 – The page proposes a place

**CX step:** the moment the last person responds, everyone sees one confident pick with a reason.

- Runs inside the last person's request: search places of the meetup's kind around the group (cafés for coffee, restaurants for dinner), get each attendee's travel time by car to about 10 of them (see Open problem: travel modes), pick the one with the shortest longest trip, and keep up to 10, best first, for Slice 4.
- Templated reason, e.g. "About 25 min for you, a similar trip for everyone"; each viewer sees only their own travel time, rounded to 5 minutes.
- Time: the agreed time, or the start of the window.
- get\_meetup returns the proposal to the organiser's assistant.

**Migration:** venue\_candidates (meetup, place ID, name, address, location, travel minutes per attendee, rank). The reason is worded for each viewer when the page loads, so it isn't stored.

**Demo:** Dev adds his starting point last and the page immediately shows the café, time and his trip; Sara's page shows the same café with her trip.

### Slice 4 – Everyone agrees, or asks for something else

**CX step:** agreeing takes one tap, and a different preference doesn't restart the planning.

- **Who's coming is the RSVP list.** Each person shows Coming, Can't make it, Responding… or Hasn't responded yet, and it changes only when they say so. "I can't make it" is in your own open row; "I can make it after all" undoes it. Until the place is confirmed, a change in who's coming looks for the place again.
- **Guests vote on the place on offer** with a thumbs up or down. The counts cover guests only and go back to zero when the place changes. Everyone coming voting up confirms it (Decision 1; the organiser counts as agreeing). The thumbs stay after confirmation, but votes then change nothing.
- **A thumbs down asks for detail, and changes nothing on its own:** an optional place from a search near the group ("Suggest a place instead") and "Feedback for \<organiser>". Only the organiser sees them.
- **The organiser decides.** The page shows what each guest said and lets the organiser confirm the place or offer another: one of the places found whose longest trip is within 15 minutes of the fairest place's (30 for places matching the venue preference, since a preference leaves fewer to choose from), or a guest's suggestion in one tap (allowed past that limit, not if someone can't get there). Everyone then votes again. The assistant does the same through get\_meetup (proposal.feedback, proposal.alternatives) and update\_meetup (confirmed, or selected\_candidate\_id).
- **Venue preference.** create\_meetup takes the organiser's words ("Italian", "spicy food"), sent to Google's Text Search as is; fairness still picks among the results. If nothing matching is fair for everyone, any place of the kind is proposed and the page says so. update\_meetup can set or clear it later, which searches again once everyone is in.
- **API layer.** One viewer-scoped, versioned meetup state, built in one place and used by the page, GET /m/\<token>/state and the MCP tools. It carries the venue's details and location, the viewer's own trip and starting point, the votes and, for the organiser, the feedback and the places they can offer. The page renders from it, so details and a map can be added without model changes.
- **Google costs stay on the lowest tiers.** The venue search is Nearby or Text Search Pro, the cheapest that returns names; every other call is Essentials. Rating, price, hours, website and traffic-aware times are left out until agreed, and a test guards the field list.
- **Claims.** A name tapped but not answered within 10 minutes is free to tap again, and the page ignores a second tap while a request is in flight.

**Migration:** on venue\_candidates: details (JSON), matches preference, suggested by; on attendees: vote, vote comment, claimed at (can't make it is a state); on meetups: selected venue candidate, venue preference.

**Demo:** Dev gives the place a thumbs down and suggests another; Ahmed sees it and offers it in one tap; Sara and Dev give it a thumbs up, and the page and Ahmed's assistant both say Confirmed.

### Slice 5 – The plan holds until the meetup

**CX step:** the confirmed plan is easy to use on the day, and a change is handled without confusion.

- The page shows the venue, the time, and the address as a link to the person's maps app.
- **The organiser changes the plan from the page or the assistant.** "Change the plan" sits at the foot of the proposed place (at the bottom of the page before there is one): a new agreed time or rough window keeps the place and everyone votes again; Cancel the meetup asks first, then shows "This meetup was cancelled" to everyone.
- **The MCP tools follow CRUD:** create\_meetup, get\_meetup, update\_meetup (venue\_preference, selected\_candidate\_id, time, confirmed, in that order) and delete\_meetup, which cancels; get\_meetup still returns a cancelled meetup.
- Two hours after the start (never before a window ends) the page says the meetup has ended and shows where it was. Both cancelled and ended are worked out when the page loads, and nothing about the meetup changes after.
- Open pages pick up a new time or a cancel by themselves, including the time at the top of the page.
- Tapping your thumb again takes your vote back.
- A tool explorer at /agent lists every MCP tool, runs it with JSON arguments and shows the response.

**Migration:** none.

**Demo:** Ahmed asks his assistant to move it to 5pm; the page shows the new time and asks everyone to vote again; a meetup dated in the past shows as ended.

## Decisions needed

| # | Decision | Recommendation | Gates | State |
| --- | --- | --- | --- | --- |
| 1 | When is a three-person meetup confirmed? | When every guest coming gives the place a thumbs up (the organiser counts as agreeing), or when the organiser confirms. No timer. | Slice 4 | Decided |
| 2 | Maps provider for the prototype | Google Maps Platform for everything: address autocomplete, venue search and travel times (by car for now). One API key. | Slices 2 and 3 | Decided |
| 3 | Google account and API key | You create the key with only Places API (New), Geocoding API and Routes API enabled, on a project with billing, and add it in the Render dashboard as GOOGLE\_MAPS\_API\_KEY | Slice 2 | Decided |
| 4 | How much to spend on Google | Every call on its lowest tier. The venue search is the one exception, on Nearby or Text Search Pro, because no cheaper search returns names. Any field or option that raises a tier is called out with its price and confirmed first. | Slices 3 and 4 | Decided |

The free Render database expires on Dec 28, 2026; upgrade it before then if demo data should survive.

## Open problem: one person across devices and surfaces

A claim on the shared page belongs to the browser that made it, so the same person can't continue on another device or surface. Found Nov 28, 2026 while making claims server-side; come back to it before the links go beyond demos.

**What works now.** The server holds who is who: tapping a name stores a claim token on the attendee and in that browser's cookie. A name can't be claimed while someone else holds it or after it has responded, one browser holds one name, and "Not me" releases the claim and resets that person to not responded. A name tapped but not answered within 10 minutes is free to tap again.

**What it leaves out:**

- Sara claims her name on her phone, then opens the link on her laptop: her name shows as Responding… or Ready, and she can't act as herself there.
- The organiser's assistant gives their starting point through create\_meetup: they have responded but hold no claim, so they can't claim their own name on the page to see or change it. Workaround for now: leave the starting point out of create\_meetup and add it on the shared link.
- Clearing cookies or switching browsers locks a person out of their own name until it is released, and only the browser holding the claim can release it.

**Decided against for now: more links.** A personal or organiser link per person was built and dropped on 2026-11-29: one link per meetup is simpler to share and explain. Verification codes (in Cut for now) are the likelier fix when this matters.

## Open problem: travel modes

Every trip is timed by car for now, and nobody chooses how they travel. Found Nov 29, 2026 while building Slice 3; come back to it before transit or walking matter to a demo.

**Why it's out.** The pick favours whoever has the slowest trip, so a self-reported travel mode lets anyone pull the meetup towards themselves: say "walking" and the place moves next to you. If everyone says walking, the group is back to a place that is fair on paper and far for some.

**What works now.** Starting points only, on the page and through create\_meetup. The proposal times every trip by car and says so ("About 25 min for you by car"). The travel\_mode column stays and always holds driving; the maps provider still supports transit, walking and cycling for when this comes back.

**Options to weigh:**

- Use a travel mode only when it makes the trip faster than driving (say, transit into a dense city), never slower.
- Cap how much one person's mode can move the pick, e.g. no further than a set share of the distance towards them.
- Let the organiser set one mode for the group instead of each person choosing.
- Treat a slow mode as a preference shown to everyone ("Sara is walking") so the group can see and question it.

## Open problem: design, and visual maps

The page grew slice by slice and is all text: the place on offer, the votes, the organiser's view of feedback and suggestions, the RSVP list and "Change the plan" are stacked in one column, and a venue is a name, an address and a maps link. Found on 2026-11-30 after Slice 5; come back to it before demos with people outside the team.

**What works now.** The page renders entirely from the viewer-scoped meetup state (GET /m/\<token>/state). It already carries the venue's location, the locations of the places the organiser can offer and of guests' suggestions, and the viewer's own starting point, so a redesign or a map needs no model changes. The proposal card has a marked spot for a map.

**What to work out:**

- **Privacy on a map.** Show the venue and the viewer's own starting point, never anyone else's. Even a marker for the middle of the group or the search circle can give someone away in a two-person meetup.
- **Cost.** Google's Maps Embed API is free to load; Static Maps and the Maps JavaScript API are billed per load, and the page refreshes itself every few seconds. Pick the cheapest map that does the job and confirm its cost first (Decision 4).
- **What a map is for.** Seeing the place on offer relative to yourself; the organiser comparing the places found and guests' suggestions; a guest picking a place to suggest from a map instead of a search box.
- **The layout.** One page serves guests and the organiser through every phase (gathering, agreeing, confirmed, cancelled, ended). Consider clearer sections or views per role and phase, mobile first, and an RSVP list that stays legible as groups grow.
- **Refactoring.** The Edge partials (meetup\_people, meetup\_proposal, host\_panel) and the hand-written swap-and-poll script carry a lot of state. A redesign is the moment to decide between server-rendered fragments and rendering the meetup state in the browser.

## Cut for now

These stay in the technical design but don't change what people see in the flow, so the prototype leaves them out:

- Verification codes and device sessions
- Background jobs: the queue, scheduled venue re-checks, deleting precise points after the meetup
- Reachable-area overlap and widening (Slice 3 searches around the group instead), H3 cells, PostGIS geography columns
- Event log, agent permission levels and user\_confirmed
- **MCP authorization (OAuth) for the assistant side.** The URL secret that stood in for it was removed on 2026-11-30, so /mcp and the tool explorer at /agent are open: anyone who finds them can create meetups, which also spends the Google allowance.
- Calendar feed, anchors, saved places
- Log redaction, provider call caps and fallbacks

The choices that matter most for trust (MCP authorization, verification, precise-point deletion, the reachable-area overlap) come back first after the prototype.
