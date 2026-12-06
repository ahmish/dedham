# Meetup Agent – High-Level Technical Design

An MCP-first meetup service built around a hub-and-spoke data model, a two-layer identity, privacy enforced in one layer, and support for groups from day one. User flows live in the companion doc, Meetup Agent – Use Cases & User Journeys.

## Technical tenets

**Customer experience comes first.** It is made of three pillars, in priority order: trust, accuracy and low friction. When they conflict, trust wins, and friction is then reduced through opt-in capability.

### 1. Trust

- **Collect the least, keep it the shortest.** Precise locations are short-lived; others never see anyone's location, area or travel time, enforced in one privacy layer.
- **Agents propose, people decide.** Committing actions need a human or an explicit, revocable grant.
- **Explainable and auditable.** Every pick carries a reason; every action is logged with its actor.
- **No growth at trust's expense.** No contact scraping and no messages sent on a user's behalf without their action.

### 2. Accuracy

- **Right beats fast.** Planning is asynchronous, so we spend the time needed to get the recommendation right; quality of the pick matters more than response speed.
- **Fresh facts at decision time.** Hours, closures and travel times are re-checked before a pick is shown and again near the meetup.
- **Fit the people, not just the map.** Picks reflect real travel times, travel modes, stated preferences and fresh provider data, never a naive midpoint.
- **Confidence is explicit.** Thin data (missing hours, an area too coarse to route well) lowers a venue's rank or prompts one question.
- **Degrade honestly.** If a provider fails, fall back to another source or say what is uncertain, rather than return a weaker pick as if it were confident.

### 3. Low friction

- **Every tap and question must earn its place.** Pick first, tweak after; ask only when a wrong guess is costly.
- **Invisible by default.** MCP first, living where users already are; our own surfaces are lightweight fallbacks.
- **Opt in to less effort.** A calendar feed, saved places and agent grants remove steps, always by the user's choice.
- **One identity, many doors.** A stable person ID from the first tap, so a guest becomes an organiser without starting over.

### Supporting engineering principles

These serve the pillars above rather than standing beside them.

- **No LLMs in the request flow.** Our service is fully deterministic at runtime: no LLM or agent call handles a user request, to remove prompt-injection risk, reduce attack surface and keep costs predictable. LLMs and agents are welcome in development (coding, testing, tuning, analysis). Language understanding happens in the user's own assistant, which calls our MCP tools with structured input; we validate that input strictly and treat it as untrusted. Reasons, labels and messages come from templates, not generation.
- **Reduce technical complexity wherever we can.** Prefer the simplest design that meets the pillars: fewer services, fewer stored states, managed components over custom ones, and no abstraction without a real need. Complexity must justify itself the way a tap must.
- **Maintainable and debuggable.** Data, logs and events are human readable: locations carry plain labels, states and reasons are named in words, and any pick or agent action can be traced and explained by an engineer without special tooling, without exposing private data.
- **Own the core, rent the rest.** Our IDs for people; venues are rented from providers at first; third parties behind swappable adapters protect reliability and accuracy.
- **Built for groups from day one.** Never assume two attendees; groups change rules, not schema.
- **Simple state, derived detail.** Few stored states, nothing that depends on nudges.

## Architecture at a glance

- **Channels:** MCP tools for AI assistants (primary), one shared meetup page with verification (fallback), an optional subscribed calendar feed.
- **Core service:** meetup orchestration, venue selection engine, identity service, notifications.
- **Privacy layer:** the single place where precise data is turned into what others may see.
- **Providers behind adapters:** routing, places, messaging and sign-in. Venue candidates keep provider place IDs only for a meetup's life; the calendar is a feed we generate, not a provider account.

## Compute model

User requests do only fast database reads and writes; all heavy work runs as background jobs, and quality is never traded for speed. Target: a proposal within about 5 seconds normally; after about 20 seconds the page says "This will be here when you come back" while the job continues.

### Platform

- **One service** (no microservices) on managed hosting.
- **One managed Postgres** with PostGIS and H3 for locations, and a Postgres-backed job queue for background and scheduled work. No separate queue system.
- **Metrics:** time to proposal, provider errors and latency, cost per meetup. Logs are human readable and free of precise or full contact data.
- **Budget:** a cap on provider calls per meetup.

### In the user's flow (synchronous)

1. **create\_meetup:** validate input against the schema; write meetup, attendees and link; return the link.
2. **Organiser confirms starting point:** save cell and precise point; enqueue the reachable-area job; return.
3. **Guest opens link:** read the meetup.
4. **Verification:** send code (one SMS provider call); check code; create device session.
5. **Last starting point confirmed:** save; enqueue the build-proposal job; page shows "Finding a spot for you both" and polls a status endpoint every 1 to 2 seconds.
6. **Accept, decline or Something else:** record the response; mark Confirmed when the decision rule is met. Calendar feeds are generated on read.

### Background jobs (asynchronous)

1. **Reachable area, per attendee:** on each starting-point confirmation, compute the reachable area for cell, mode and time bucket; skip on cache hit.
2. **Build proposal, when the last attendee responds:**
   - Compute the overlap; widen if too small (larger reachable areas, also cached).
   - One hosted places search limited to the overlap, capped at about 20 results.
   - Rough-rank, then one routing matrix call from each attendee's precise point to the top 10 to 15.
   - Score with the versioned config; fetch fresh details and hours for the top 5.
   - Choose pick, two backups and time; write candidates with reasons; update status so the page shows the proposal.

### Scheduled jobs

- Venue re-checks the day before and the morning of the meetup.
- Delete precise points on Completed or Cancelled.
- Expire links; reduce logs after 90 days; anonymise meetups after 12 months.

### What is recomputed

| Item | When | Cost |
| --- | --- | --- |
| Reachable areas | Rarely; cached by cell, mode and time bucket, refreshed after a few days | Routing calls on cache miss only |
| Exact travel times | Every meetup (uses precise points we do not keep) | One matrix call |
| Places search and details | Every proposal and re-check | One search, up to 5 detail calls |
| Scoring | Starting point changes, Something else, venue problem | Usually none: re-scores existing candidates |

```mermaid
sequenceDiagram
    actor Sara
    participant L as Shared Page
    participant S as Service
    participant DB as Postgres + Job Queue
    participant J as Background Worker
    participant P as Places / Routing Providers
    Sara->>L: Confirms starting point
    L->>S: Save starting point
    S->>DB: Write + enqueue build-proposal
    S-->>L: Accepted
    L-->>Sara: "Finding a spot for you both"
    J->>DB: Take job
    J->>DB: Cached reachable areas
    J->>P: Places search in overlap (max ~20)
    J->>P: Matrix: attendees to top 10-15
    J->>J: Score with config
    J->>P: Details for top 5
    J->>DB: Write candidates + proposal
    loop Every 1-2 seconds
        L->>S: Status?
        S->>DB: Read
    end
    S-->>L: Proposal ready
    L-->>Sara: Café X, Tue 4pm
```

## MCP tool surface

Four tools, all called by the organiser's assistant. Guests never use MCP: the shared page calls the same backend through internal endpoints. The proposal is built automatically once the last starting point arrives, so there is no separate "suggest venues" tool.

| Tool | Purpose | Needs user\_confirmed under suggest-only |
| --- | --- | --- |
| create\_meetup | Create the meetup with invitees, time, the organiser's starting point and the zone; returns the shared link | No (nothing is sent; the organiser shares the link himself) |
| get\_meetup | Read status, who we're waiting on, the proposal, and any change needing attention | No |
| respond\_to\_proposal | The organiser accepts, declines or asks for Something else | Accept and decline: yes |
| update\_meetup | Change the time or starting point, add or remove invitees, correct a contact, approve a backup, reset the link, cancel | Yes, except changing his own starting point |

**Prototype scope:** intent `coffee`, two attendees, fair zone. Groups and anchors are already in the schema so adding them later is additive; until then the service returns `not_supported_yet`.

Inputs are structured fields, strictly schema-validated and treated as untrusted; the service never interprets free text. Responses are structured data plus a short templated, human-readable reason, so any assistant can relay them directly.

### Shared rules

- Every object sets `additionalProperties: false`; every string has a `maxLength`; closed sets are enums. Anything else is rejected with `invalid_input`.
- IDs are opaque strings we issue. Times are ISO 8601 with an IANA time zone. Phone numbers are E.164.
- Addresses are resolved by the geocoding adapter (deterministic, no LLM). Labels in responses stop at neighbourhood or town level.
- `user_confirmed: true` means the assistant asked its person and they said yes. It is required where the table says so unless the caller's agent grant covers the action. Every call is logged with the assistant, the grant and whether it was confirmed.
- Every response carries a `summary`: a templated, plain-language line the assistant can relay as is.

### Shared definitions

```json
{
  "$defs": {
    "contact": {
      "oneOf": [
        { "type": "object", "additionalProperties": false, "required": ["phone"],
          "properties": { "phone": { "type": "string", "pattern": "^\\+[1-9][0-9]{6,14}$" } } },
        { "type": "object", "additionalProperties": false, "required": ["email"],
          "properties": { "email": { "type": "string", "format": "email", "maxLength": 254 } } }
      ]
    },
    "time": {
      "type": "object", "additionalProperties": false, "required": ["timezone"],
      "properties": {
        "start": { "type": "string", "format": "date-time" },
        "window": { "type": "object", "additionalProperties": false, "required": ["earliest", "latest"],
          "properties": { "earliest": { "type": "string", "format": "date-time" },
                          "latest": { "type": "string", "format": "date-time" } } },
        "timezone": { "type": "string", "maxLength": 64 }
      },
      "oneOf": [ { "required": ["start"] }, { "required": ["window"] } ]
    },
    "origin": {
      "type": "object", "additionalProperties": false, "required": ["travel_mode", "place"],
      "properties": {
        "travel_mode": { "enum": ["driving", "transit", "walking", "cycling"] },
        "place": {
          "oneOf": [
            { "type": "object", "additionalProperties": false, "required": ["saved_place_id"],
              "properties": { "saved_place_id": { "type": "string", "maxLength": 64 } } },
            { "type": "object", "additionalProperties": false, "required": ["lat", "lng"],
              "properties": { "lat": { "type": "number", "minimum": -90, "maximum": 90 },
                              "lng": { "type": "number", "minimum": -180, "maximum": 180 } } },
            { "type": "object", "additionalProperties": false, "required": ["address"],
              "properties": { "address": { "type": "string", "maxLength": 200 } } }
          ]
        }
      }
    },
    "proposal": {
      "type": "object",
      "properties": {
        "venue": { "type": "object", "properties": {
          "name": { "type": "string" }, "address": { "type": "string" },
          "maps_url": { "type": "string" }, "provider_place_id": { "type": "string" } } },
        "start": { "type": "string", "format": "date-time" },
        "time_label": { "type": "string", "examples": ["Tue 1 Dec, 4pm Eastern"] },
        "reason": { "type": "string", "examples": ["About 25 minutes for you, a similar trip for Sara; parking nearby"] },
        "backups_available": { "type": "integer" }
      }
    },
    "error": {
      "type": "object", "required": ["code", "message"],
      "properties": {
        "code": { "enum": ["invalid_input", "not_found", "forbidden", "needs_user_confirmation",
                           "not_supported_yet", "rate_limited", "provider_unavailable", "too_far_apart"] },
        "message": { "type": "string" },
        "field": { "type": "string" }
      }
    }
  }
}
```

### create\_meetup

```json
{
  "input": {
    "type": "object", "additionalProperties": false,
    "required": ["intent", "attendees", "time", "organiser_origin"],
    "properties": {
      "intent": { "enum": ["coffee"] },
      "title": { "type": "string", "maxLength": 80 },
      "attendees": { "type": "array", "minItems": 1, "maxItems": 24,
        "items": { "type": "object", "additionalProperties": false, "required": ["full_name", "contact"],
          "properties": { "full_name": { "type": "string", "maxLength": 80 },
                          "contact": { "$ref": "#/$defs/contact" } } } },
      "time": { "$ref": "#/$defs/time" },
      "organiser_origin": { "$ref": "#/$defs/origin" },
      "zone": {
        "type": "object", "additionalProperties": false, "required": ["mode"],
        "properties": {
          "mode": { "enum": ["fair", "anchored"], "default": "fair" },
          "anchor": { "oneOf": [
            { "type": "object", "additionalProperties": false, "required": ["place"],
              "properties": { "place": { "type": "string", "maxLength": 200 } } },
            { "type": "object", "additionalProperties": false, "required": ["attendee_index"],
              "properties": { "attendee_index": { "type": "integer", "minimum": 0 } } }
          ] }
        }
      }
    }
  },
  "output": {
    "meetup_id": "mt_7Qk2...",
    "status": "planning",
    "link_url": "https://<domain>/m/<unguessable>",
    "calendar_feed_url": "webcal://<domain>/m/<unguessable>.ics",
    "organiser_origin_label": "North Attleboro",
    "attendees": [ { "attendee_id": "at_...", "full_name": "Sara Khan", "state": "invited" } ],
    "summary": "Coffee with Sara is set up. Share this link with her."
  }
}
```

### get\_meetup

```json
{
  "input": {
    "type": "object", "additionalProperties": false, "required": ["meetup_id"],
    "properties": { "meetup_id": { "type": "string", "maxLength": 64 } }
  },
  "output": {
    "meetup_id": "mt_7Qk2...",
    "status": "planning | confirmed | completed | cancelled",
    "attendees": [ { "attendee_id": "at_...", "full_name": "Sara Khan", "state": "responded" } ],
    "waiting_on": ["Sara Khan"],
    "proposal": { "$ref": "#/$defs/proposal" },
    "needs_attention": { "reason": "venue_closed", "backup": { "$ref": "#/$defs/proposal" } },
    "summary": "Waiting for Sara to add where she's coming from."
  }
}
```

`proposal` and `needs_attention` are `null` when absent. Assistants call this when their person asks, or right after any other call; nothing is pushed.

### respond\_to\_proposal

```json
{
  "input": {
    "type": "object", "additionalProperties": false, "required": ["meetup_id", "response"],
    "properties": {
      "meetup_id": { "type": "string", "maxLength": 64 },
      "response": { "enum": ["accept", "something_else", "decline"] },
      "refinement": { "enum": ["quieter", "closer_to_me", "different_time", "cheaper"] },
      "user_confirmed": { "type": "boolean", "default": false }
    },
    "if": { "properties": { "response": { "const": "something_else" } } },
    "then": { "required": ["refinement"] }
  },
  "output": {
    "status": "confirmed",
    "proposal": { "$ref": "#/$defs/proposal" },
    "summary": "You're set: Café X, Dedham, Tue 1 Dec, 4pm Eastern."
  }
}
```

`something_else` re-scores the existing candidates and returns the new proposal straight away; no new provider calls.

### update\_meetup

```json
{
  "input": {
    "type": "object", "additionalProperties": false, "required": ["meetup_id", "changes"],
    "properties": {
      "meetup_id": { "type": "string", "maxLength": 64 },
      "user_confirmed": { "type": "boolean", "default": false },
      "changes": {
        "type": "object", "additionalProperties": false, "minProperties": 1, "maxProperties": 1,
        "properties": {
          "time": { "$ref": "#/$defs/time" },
          "organiser_origin": { "$ref": "#/$defs/origin" },
          "add_attendees": { "type": "array", "maxItems": 24, "items": {
            "type": "object", "additionalProperties": false, "required": ["full_name", "contact"],
            "properties": { "full_name": { "type": "string", "maxLength": 80 },
                            "contact": { "$ref": "#/$defs/contact" } } } },
          "remove_attendee_id": { "type": "string", "maxLength": 64 },
          "correct_contact": { "type": "object", "additionalProperties": false,
            "required": ["attendee_id", "contact"],
            "properties": { "attendee_id": { "type": "string", "maxLength": 64 },
                            "contact": { "$ref": "#/$defs/contact" } } },
          "approve_backup": { "const": true },
          "reset_link": { "const": true },
          "cancel": { "const": true }
        }
      }
    }
  },
  "output": {
    "status": "planning",
    "link_url": "present only after reset_link",
    "warnings": ["Sara had already verified; her devices were signed out."],
    "summary": "Updated Sara's number to one ending 5678."
  }
}
```

One change per call keeps each action atomic, easy to confirm and easy to read in the event log. Changing the time, a starting point or an attendee after a proposal exists moves the meetup back to Planning and rebuilds the proposal.

## Data model

The meetup is the hub; everything else hangs off it.

| Entity | Key fields | Notes |
| --- | --- | --- |
| Person | person\_id, display name | Stable internal ID from the first tap; identity, not an account |
| Identifier | person\_id, type (phone, email, Apple, Google), verified | Many per person; login methods attach here |
| Profile | person\_id, stated preferences (diet, saved places, usual travel mode) | What the user told us |
| Meetup | meetup\_id, organiser, intent, time or window, status, zone mode (fair / anchored), anchor, fairness rule, decision rule | Fairness and decision rules are pluggable for groups |
| Anchor | type (place / person), place ref or attendee\_id | A person anchor points to an attendee, never copies a location |
| Attendee | meetup\_id, person\_id, starting area, invited contact (phone or email), precise point (short-lived), travel mode, state (invited, responded, accepted, declined) | Two or more per meetup; per-meetup details live here |
| Venue | venue\_id, name, coarse location, category | Deferred: not stored at start (see Third-party dependencies and provider abstraction) |
| Venue candidate | meetup\_id, provider, provider\_place\_id, name and address (meetup life), scores (fairness, effort, quality, fit), reason, rank, scoring\_version | A fresh set per search, kept for explainability |
| Selection | meetup\_id, venue candidate, time option, selected\_at, confirmed\_by | Many over time; latest wins, so switches are clean |
| Event log | meetup\_id, actor (person or agent), action, reason, timestamp | Audit trail of what the agent did and why |

Defined in their own sections: Time option (Time and availability), Notification (Notifications), Meetup link, Device session and Consent (Guest links and consent), Agent grant (Agent permissions) and Route cache (Compute model; live at launch). Feedback and learned preferences are out of scope for now.

```mermaid
erDiagram
    PERSON ||--o{ IDENTIFIER : "logs in with"
    PERSON ||--|| PROFILE : has
    PERSON ||--o{ ATTENDEE : "takes part as"
    PERSON ||--o{ DEVICE_SESSION : "verified on"
    PERSON ||--o{ CONSENT : grants
    PERSON ||--o{ AGENT_GRANT : authorises
    MEETUP ||--|{ ATTENDEE : includes
    MEETUP ||--|| MEETUP_LINK : "shared via"
    MEETUP ||--o| ANCHOR : "may have"
    ANCHOR }o--o| ATTENDEE : "person anchor"
    MEETUP ||--o{ VENUE_CANDIDATE : "considers (provider place IDs)"
    MEETUP ||--o{ TIME_OPTION : considers
    MEETUP ||--o{ SELECTION : records
    SELECTION }o--|| VENUE_CANDIDATE : picks
    SELECTION }o--|| TIME_OPTION : "at time"
    MEETUP ||--o{ NOTIFICATION : sends
    MEETUP ||--o{ EVENT_LOG : logs
```

## Locations

Location is one shared type used by profile saved places and attendees. Only the attendee holds a precise point, and only for the life of the meetup.

| Field | Purpose | Retention |
| --- | --- | --- |
| Area cell | Coarse grid cell (e.g. H3, neighbourhood size); used for caching and long-term storage | Long term |
| Precise point | Latitude/longitude for accurate routing; never shown, never logged | Deleted when the meetup completes or is cancelled |
| Source | Live GPS, dropped pin, address search, saved place, or the user's own assistant; informs confidence | With the location |
| Label | Human-readable name, e.g. "Home" or "Cambridge, near Kendall Square"; no finer than neighbourhood or town | With the location |

**Retention (resolved):** precise points are hard-deleted, including from backups within a short window, the moment a meetup is Completed or Cancelled, with no grace period; deletion is logged in plain words. They are kept until then so the service can re-plan fairly if a venue falls through. After the meetup the page offers "Save this as Work for next time?": only on yes does the precise point move to the profile, visible, editable and deletable. Otherwise the coarse saved place is enough to prefill next time.

**Cell size and labels (resolved):** one size everywhere, H3 resolution 7 (about 5 km², roughly a city neighbourhood or small town centre). Labels stop at town or neighbourhood level, never a street, building or nearby business; where a label would be finer than the cell, use the town name. The cell is stored in the shared location type: the attendee's starting area, profile saved places, and the route cache key. Venues are public and keep their exact location; the cell rule applies only to people.

**How it relates to the profile:**

- **Profile saved places** (Home, Work) store area cell and label by default; a precise point only on explicit opt-in.
- **Attendee** confirms a location for one meetup, referencing a saved place, plus a short-lived precise point if needed.

**Display rule:** other attendees never see a person's location, area or travel time; the privacy layer passes only the venue, the time and a fairness phrase such as "a similar trip for everyone". Labels appear only in the person's own view and in logs. If an area is too coarse for good routing (e.g. rural), ask one more tap rather than guess.

**Debuggability:** labels make data, logs and the event log readable by engineers and agents without exposing precise locations.

## Time and availability

Time is picked first, like venues: the agent proposes one venue and one time together, and each attendee makes a single decision, "Works for me", covering both.

**How the agent chooses the time:**

1. Agreed in the chat: use it.
2. Free/busy supplied by the user's own assistant (opt-in): the first slot where everyone is free.
3. Otherwise: a sensible default inside the window, e.g. the first weekday after work.

Attendees only see alternatives if they tap "different time"; the agent then offers the next best one or two slots.

| Entity / field | Key fields | Notes |
| --- | --- | --- |
| Meetup (time fields) | start (UTC), optional end, venue time zone, optional window (e.g. "next week, after work") | Times always resolved in the venue's time zone |
| Time option | meetup\_id, start, label (e.g. "Tue 1 Dec, 4pm Eastern"), source (chat, calendar, default), rank | Internal candidates and backups, like venue candidates; never voted on |
| Selection | meetup\_id, venue candidate, time option, selected\_at, confirmed\_by | The proposal is a venue + time pair, accepted together |

**Calendar privacy:** our service never accesses calendar accounts. If a user's own assistant shares free/busy for candidate times, only that answer is used; event titles, attendees and details never reach us.

**Readable times:** every time is shown and logged in words with its zone, e.g. "Tue 1 Dec, 4pm Eastern", for debugging.

No time-pick entity: an attendee's Accepted state already covers both venue and time.

## Notifications

Notifications are a small fixed set; none drives state, so ignoring one breaks nothing. The service never sends SMS from its own number to attendees and holds no calendar permissions: the calendar is an optional reflection of the plan, never a control channel.

| Type | Delivered through | Trigger |
| --- | --- | --- |
| Invite | Organiser, personally, in their own thread | Meetup created |
| Proposal | Shown on the shared page in the moment, when the last starting point is confirmed; organiser's assistant | Venue + time pair ready |
| Confirmation | Shared page; optional calendar reflection | Decision rule satisfied |
| Change or cancellation | Shared page; optional calendar reflection updates itself; organiser relays in thread | Venue, time or status changes |

**Calendar reflection (optional):**

- **Everyone, organiser included:** an "Add to my calendar" button subscribes to a per-meetup calendar feed that updates itself. The organiser's assistant simply shows him the same button or link. Works with Apple, Google and Outlook, and for people invited by phone.
- **Nothing depends on it:** decisions happen only on the page; calendar RSVPs are never read; no assistant needs calendar access.
- **Known limit:** calendar apps refresh subscribed feeds on their own schedule (Google can take many hours; verify), so late changes may appear late.

Opt-in notifications (leave now, running late, feedback) are out of scope for now.

**Channels:** the shared page, the organiser's own assistant, the organiser's own thread, and the optional calendar reflection. No SMS from a service number, no app push, no calendar account access. The only service-sent messages are a verification code the person has just requested, and change alerts emailed to the organiser (our user, at his verified email).

### Changes after confirmation

Changes are made rare, never applied without the organiser, and announced on every channel we have.

1. **Prevent:** a scheduled, deterministic job re-checks venue hours and status right before proposing, the day before, and the morning of the meetup.
2. **Organiser decides:** on a problem the service never changes a confirmed plan itself. It moves the meetup back to Planning, prepares the best backup, and waits for the organiser.
3. **Announce:**
   - **Shared page:** a banner, e.g. "Café X is closed Tuesday. Ahmed's choosing a new spot."
   - **Calendar feeds:** the event title changes to "Change: check the meetup page" (subject to refresh lag).
   - **Organiser email:** an alert to the organiser's verified email with a one-tap link to accept the backup.
   - **Organiser's assistant:** surfaces the change first in his next conversation, with one-tap accept.
   - **Relay:** the assistant or email gives the organiser a templated message for his thread, e.g. "Café X is closed, we've moved to Café Y, same time."

Residual risk: an attendee who has not subscribed to the feed and does not reopen the page relies on the organiser's relay.

**Rules:** at most one message per change (batch updates); never message anyone not personally invited.

**Data model:** a **Notification** entity: notification\_id, meetup\_id, person\_id, type, channel, delivery status, sent\_at, readable summary (e.g. "Emailed Ahmed: Café X is closed Tuesday").

## Guest links and consent

Each meetup has one shared link for every attendee, the same for two people or ten. Opening it shows shared details; acting requires a one-time verification. Nothing carries over past the meetup unless the person explicitly consents.

### Meetup link and verification

- **One link per meetup:** sent once by the organiser, anywhere: their thread, a group chat, or the calendar hold. Scales to groups without per-person links.
- **Unguessable token:** long and random, never a meetup number in the URL; stored only as a hash.
- **View without verifying:** title, time, venue name and address, attendees' full names and response status.
- **Act after verifying:** "That's me" sends a code to the phone or email the organiser invited (or Apple / Google sign-in); the device is remembered. Verified attendees can set their starting point, accept, choose Something else or decline.
- **Never shown:** other attendees' starting points or travel times, and no directions. A verified attendee sees only their own travel time, rounded. Directions come from each person's own maps app via the venue address.
- **Expires** when the meetup completes or is cancelled, then shows "this meetup has ended" and a quiet "Plan your own".

**Verification:**

- **Contacts come from the organiser:** Ahmed's assistant supplies each invitee's phone or email from his own contacts, only for people he invites; no contact scraping. We check format only (e.g. libphonenumber) and store numbers in standard international (E.164) form.
- **Possession proves validity:** "That's me" next to her name sends a code to the masked invited contact ("the number ending 1234"). The attendee cannot enter a different number.
- **Safeguards:** see Verification safeguards below.
- **Wrong number:** the page offers "Not your number? Ask Ahmed to update it."

**Correcting a contact:** through update\_meetup, no new tool. Only the organiser can change an attendee's contact; the change revokes that attendee's device sessions for the meetup; the assistant warns first if the attendee has already verified; it is logged, e.g. "Ahmed changed Sara's number to one ending 5678."

### Verification safeguards

The main threat is SMS pumping: attackers trigger codes to premium-rate numbers and we pay per text. The design already blunts it, because codes go only to contacts an organiser invited, never to a number typed on the page. What remains is one organiser creating many meetups with many fake invitees, plus code guessing and SIM swaps.

| Control | Starting value | Guards against |
| --- | --- | --- |
| Codes per invited contact | 3 per hour, 10 per day | Repeated sends to one number |
| Invitees per meetup | Capped (e.g. 25) | Fake invitee lists |
| Codes per organiser | Daily cap across all their meetups | One account fanning out |
| "That's me" taps per IP and device | Rate-limited | Scripted abuse of the page |
| Code rules | 6 digits, 10-minute expiry, void after 5 wrong tries | Brute-force guessing |
| SMS country allow-list | US only at launch | Premium-rate international fraud |
| Global SMS spend cap | Daily budget; sending pauses and an alert fires when hit | Runaway cost |
| Provider fraud protection | Use the verification provider's built-in guard (e.g. Twilio Verify) | Known pumping patterns |

**SIM swap:** accepted as low risk for a coffee meetup; a verified session only lets someone change a starting point or respond. Revisit if meetups ever carry payments or sensitive content.

**Email codes** follow the same limits, minus the country list.

**Logging:** every send, block and cap hit is logged in plain words with the masked contact, e.g. "Blocked code to the number ending 1234: hourly limit reached." All limits live in config so they can be tuned without a code change to the logic.

**Guest page inputs:** taps, saved places, current location and address or place search with standard autocomplete (deterministic geocoding). No free text is interpreted, in line with no LLMs in the request flow.

### Consent

| Consent | When granted | Default |
| --- | --- | --- |
| Location for this meetup | Implied when she confirms her starting point | Precise point deleted after the meetup |
| Calendar free/busy | Only if her own assistant shares it | Off |
| Saved places | Only if she claims her identity | Off |

Each consent is recorded in plain words, e.g. "Sara allowed calendar free/busy on 27 Nov", so it is easy to debug and to show her.

| Entity | Key fields | Notes |
| --- | --- | --- |
| Meetup link | meetup\_id, token hash, created\_at, expires\_at, revoked\_at | One per meetup; grants viewing only |
| Device session | person\_id, meetup\_id, verified\_via, created\_at, revoked\_at | Created after verification; remembers the device |
| Consent | person\_id, purpose, status (granted / withdrawn), changed\_at, readable summary | Withdrawal takes effect immediately |

## Scoring config

Scoring uses one versioned config kept in the codebase, not per-user data, and every pick records the version that produced it.

- **One config:** weights for fairness, total effort, quality and practical fit, plus switches such as "when anchored, fairness only breaks ties". Changes go through normal code review and history.
- **Rules by mode, in the same config:** fair zone, place anchor and person anchor each adjust the weights (a person anchor puts that person's trip first); pairs balance both trips, groups keep the longest trip short.
- **Traceable picks:** each venue candidate stores its scoring version, score breakdown and readable reason, so "why Café X?" can be answered even after weights change.
- **No new entity:** one added field, scoring\_version, on the venue candidate.

**Refinements:** "Something else" offers fixed options (quieter, closer to me, different time, cheaper), each a defined scoring adjustment in the config. Unusual requests are only possible through the user's own assistant. Reasons are filled from templates using the score breakdown, e.g. "About {your\_time} for you, a similar trip for everyone; {fit reason}". Other attendees' travel times are never shown.

**Default weights (resolved):**

- **Starting defaults (fair zone):** fairness and total effort weighted highest and about equal, quality next, practical fit lowest. Hard needs such as parking for a driver are pass/fail filters, not scores.
- **Validate by hand:** run realistic test meetups (e.g. North Attleboro to Cambridge) and have people judge whether picks feel right.
- **Tune with implicit signals:** the rate of "Something else" on the first pick, which backup was chosen instead and how it differed, and meetups cancelled or moved after confirming. These are already in the event log: no prompts, no new taps, no new entities.
- **Global, not personal:** signals adjust the one shared, reviewed, versioned config; no per-user profiles. An explicit thumbs up can be added later if implicit signals are not enough.

**Travel-time limit and rounding (resolved):**

- **Limit:** start at 20 minutes each and widen in 10-minute steps until the overlap holds at least three good venues, capped at 60 minutes. Beyond that, say honestly that attendees are too far apart and suggest anchoring instead.
- **Rounding:** each verified attendee sees only their own travel time, rounded to the nearest 5 minutes; other attendees' times are never shown. Directions come from each person's own maps app.
- Both live in the scoring config.

## Reservations

The first version makes no bookings: if a venue has a booking page, the proposal links to it.

- **Later:** a single **Reservation** entity (selection\_id, provider, booking reference, status, readable summary), behind the existing BookingProvider adapter.
- **Always human-approved** when a deposit or any cost is involved, at every agent permission level.

## Statuses and transitions

Meetups and attendees each have four states. No state depends on reminders, deadlines or check-ins; finer detail inside Planning (searching, waiting on Sara) is derived from attendee states, not stored. Every transition is written to the event log with its actor and reason.

### Meetup states

```mermaid
stateDiagram-v2
    [*] --> Planning: create_meetup
    Planning --> Planning: inputs arrive / suggest / "something else"
    Planning --> Confirmed: decision rule satisfied
    Confirmed --> Planning: venue unavailable or time change
    Confirmed --> Completed: meetup time passed
    Planning --> Cancelled: organiser cancels / too few attendees
    Confirmed --> Cancelled: organiser cancels / too few attendees
    Completed --> [*]
    Cancelled --> [*]
```

| From | To | Trigger | Actor |
| --- | --- | --- | --- |
| (new) | Planning | Meetup created | Organiser or agent |
| Planning | Confirmed | Decision rule satisfied (pair: the guest accepts, since the organiser's request counts as his acceptance; group: silence counts as yes, decline opts out, organiser override) | Attendees or organiser |
| Confirmed | Planning | Venue unavailable or time changed; previous selection kept in history | System or organiser |
| Confirmed | Completed | Meetup time has passed; offers "Save this place?" and deletes precise points | System (time-based) |
| Planning or Confirmed | Cancelled | Organiser cancels, or accepted attendees fall below minimum | Organiser or system |

Rule: the agent may work freely inside Planning, but moving to Confirmed or Cancelled needs a human action, or a permission level that lets the agent act.

### Attendee states

```mermaid
stateDiagram-v2
    [*] --> Invited: added to meetup
    Invited --> Responded: starting area + travel mode given
    Responded --> Accepted: accepts venue and time
    Accepted --> Responded: venue or time changes
    Invited --> Declined: declines or removed
    Responded --> Declined: declines
    Accepted --> Declined: drops out
    Declined --> Invited: re-invited
```

| From | To | Trigger |
| --- | --- | --- |
| Invited | Responded | Gives starting area and travel mode, by tap or via their assistant |
| Responded | Accepted | Taps "Works for me" on the venue and time |
| Accepted | Responded | Venue or time changes, so acceptance is renewed |
| Any | Declined | Declines, drops out, or is removed by the organiser |
| Declined | Invited | Organiser re-invites |

Dropped for simplicity: Draft, Expired and InProgress (meetup); Viewed, Attended, NoShow and Removed (attendee). Feedback is out of scope for now.

## Agent permissions

Each person sets how much an assistant may do for them without asking; the default is suggest only.

| Level | Agent may | Still needs the person |
| --- | --- | --- |
| Suggest only (default) | Plan, search, propose venues and times | Every confirmation, cancellation and message to others |
| Act within limits | Confirm or reschedule inside the person's rules (e.g. coffee only, within 30 min, weekdays) | Anything outside those rules |
| Full delegate (opt-in) | Confirm, cancel and book; person informed afterwards | Always-human actions below |

**Rules:**

- Permissions belong to the person, never the meetup: Ahmed's level never acts for Sara.
- Always-human actions at every level: anything that costs money (e.g. a deposit) and messaging someone new.
- Grants are visible and revocable in one tap, listing each connected assistant and its level.
- Every agent action is logged with the assistant and the grant it acted under.

**Data model:** a new **Agent grant** entity: person\_id, client (assistant), level, limits, granted\_at, revoked\_at. Meetup transitions to Confirmed or Cancelled check the acting party's grant.

**Granting and reviewing (resolved):**

- **Connect at suggest only:** a standard MCP sign-in and consent screen states plainly that the agent can plan and propose, never confirm or cancel without asking.
- **Upgrade in context:** after the person has approved the same kind of action a few times, the assistant offers once, e.g. "Confirm coffee meetups like this without asking, within 30 minutes of you on weekdays?" One yes creates an act-within-limits grant with those limits in plain words.
- **Full delegate is never offered;** it is chosen deliberately on the review page.
- **Review page,** linked from every confirmation: each connected assistant, its level, its limits and recent actions with reasons from the event log.
- **Revoke in one tap,** effective immediately, falling back to suggest only.
- **No expiry:** grants last until revoked.

## Third-party dependencies and provider abstraction

Every third-party source sits behind a provider-neutral interface, and the data model stores our own IDs and attributes, never a provider's shape. Providers supply what exists; we own what it is good for.

### Dependencies

| Capability | Candidate providers | Criticality | Key risks |
| --- | --- | --- | --- |
| Routing and travel time | Google, Mapbox, OpenTripPlanner (transit) | Critical: drives the fair zone | Cost multiplies with group size; transit coverage varies |
| Places discovery and details | Google Places, Apple Maps, Foursquare, OpenStreetMap | Critical | Storage and mixing limits in terms; stale hours and closures |
| Booking and live busyness | OpenTable, Resy, popular-times data | Nice to have | Partner access, coverage gaps |
| Calendar | Google Calendar, Microsoft 365, Apple | Low | Resolved: no account access; everyone subscribes to a per-meetup feed; feed refresh lag |
| Messaging and verification | SMS and email providers | High | Used only for verification codes and organiser alerts; SMS pumping (see Verification safeguards) |
| Identity sign-in | Apple, Google | High | Provider-specific account linking |

Licensing must be checked per provider before launch, since terms change. For example, some providers allow storing only their place ID long term, and OpenStreetMap requires attribution and share-alike handling.

### Abstraction layer

The core service calls capability interfaces, never providers directly. Each provider is an adapter behind one of them.

| Interface | Operations |
| --- | --- |
| RoutingProvider | travel\_time(origin, destination, mode, time); reachable\_area(origin, mode, time, limit) |
| PlacesProvider | search(zone, category, time); details(provider\_place\_id) |
| BookingProvider | availability(venue, time, party\_size); reserve(...) |
| CalendarProvider | subscription\_feed (per meetup); no account access |
| MessagingProvider | send\_code, send\_message |

Adapters let us use a cheaper provider by default, fall back when one fails, mix providers (e.g. OpenStreetMap for discovery, Google for final hours) and swap one out without touching the data model.

### Venue data model built on the abstraction

**Starting decision (Nov 2026): no local venue table.** For simplicity, venues are fetched live per meetup: one hosted places search limited to the overlap (capped at about 20 results), then fresh details for the top 5. Venue candidates store the provider, the provider place ID, and the name and address for the life of the meetup, within provider terms (verify which fields may be stored). The adapter stays, so a venue table can be layered in later without redesign.

**Revisit when:**

- Places cost per meetup exceeds the set budget.
- Live search makes proposals too slow.
- A provider changes terms or pricing adversely.
- We decide to curate venue knowledge ourselves.

**Deferred design** (layer in when a trigger is hit):

| Entity | Key fields | Notes |
| --- | --- | --- |
| Venue | venue\_id, name, coarse location, category | Our stable ID; the one truth providers map onto |
| Provider link | venue\_id, provider, provider\_place\_id, match confidence, matched\_at | Many per venue; bad matches can be split apart |
| Provider snapshot | venue\_id, provider, field (hours, rating, price, photos), value, fetched\_at, retain\_until | A cache with source and allowed retention per field, never treated as ours |
| Venue attribute | venue\_id, attribute (good for, parking, vibe, step-free), value, time of day, source, confidence | Our own curated knowledge: the moat |
| Route cache | origin area, mode, time bucket, reachable area, provider, fetched\_at | Live at launch, not deferred (see Compute model): cuts routing cost; keyed by coarse area, never precise points; subject to provider caching terms |

```mermaid
erDiagram
    VENUE ||--o{ PROVIDER_LINK : "maps to"
    VENUE ||--o{ PROVIDER_SNAPSHOT : "caches"
    VENUE ||--o{ VENUE_ATTRIBUTE : "knows"
    VENUE_CANDIDATE }o--|| VENUE : "refers to"
```

**Matching:** (deferred design) an entity-resolution step links provider records to one venue\_id by name similarity, distance and address, recording confidence so matches can be reviewed.

**Freshness:** hours and open/closed status are re-checked near meetup time, not only at search; details are fetched only for the shortlist.

## Identity

Identity has two layers, so a guest becomes an organiser without starting over.

1. **Identity:** a stable person\_id created on the first tap, linked to the phone or email the invite reached.
2. **Profile:** stated preferences the user chooses to give.

**Claiming:** a guest verifies with a code to the same phone or email, or signs in with Apple or Google, and lands in their existing history. A mismatched identifier triggers an explicit "is this you?" link-up, never a silent merge.

**Primary identifier (resolved):** none. The person\_id is the anchor; phone and email are equal ways in, and any verified identifier can be used to sign in. The contact channel defaults to the one the invite came through (usually phone for a texted link) until the person chooses otherwise.

**Growth loop:** each invite creates a new person; the shared meetup page offers a quiet "Plan your own meetup", prefilled from what she confirmed in this meetup ("Cambridge, by transit"). No contact scraping and no messages sent on a user's behalf.

## Auth and identity implementation

One identity model we own, reached through three doors with different sign-in methods. Built on AdonisJS (stack chosen Nov 2026): its session and access-token guards, Ally for social sign-in, signed URLs and Bouncer policies cover most of it; MCP OAuth uses a managed identity provider.

**Core:** `Person` is the AdonisJS auth model; `Identifier` rows attach phone, email, Apple, Google and identity-provider subject IDs. No passwords. A vendor's user ID is only ever an identifier, never our person\_id, which keeps identity keying a two-way door.

| Door | Who | Sign-in | Prototype |
| --- | --- | --- | --- |
| MCP | Organiser's assistant | OAuth 2.1 bearer tokens from a managed identity provider; we are the resource server | AdonisJS access-token guard, tokens issued by hand to test organisers |
| Shared page | Guests and attendees | Code via Twilio Verify to the invited contact, then a secure http-only session cookie (the device session) | Same |
| Web | Organiser: review page, claiming, approve links | Code to phone or email, or Apple / Google via Ally; change-alert emails carry a signed, short-lived, single-use URL for one action | Code sign-in only |

**MCP OAuth requirements** ([MCP authorization spec](https://modelcontextprotocol.io/specification/latest/basic/authorization)):

- Our MCP server validates tokens and never issues them; the managed provider is the authorization server.
- Publish OAuth Protected Resource Metadata (RFC 9728) at `/.well-known/oauth-protected-resource`, and return it in the `WWW-Authenticate` header on a 401.
- Choose a provider that supports Client ID Metadata Documents; Dynamic Client Registration is deprecated.
- Validate audience (resource indicator), expiry and issuer on every call; map the token's subject to an Identifier and its client to an Agent grant.

**Authorization:** one set of Bouncer policies used by MCP tools, page routes and jobs alike: only the organiser changes contacts, approves backups or cancels; only a verified attendee responds for themselves; the caller's agent grant decides whether `user_confirmed` is required.

**Linking:** verifying an identifier we have not seen before for an existing person triggers the explicit "is this you?" step, never a silent merge.

**Accepted trade-off:** two sign-in systems behind one person table: guests verify through our own Twilio flow, organisers' assistants through the identity provider. Routing guests through the provider would push them towards accounts and add friction.

**Open:** which managed identity provider to use for MCP OAuth.

## Privacy and security

- **Location minimisation:** precise points live on the attendee record only until the meetup ends, then are deleted; coarse areas are retained.
- **One privacy layer:** the engine computes on precise points; everything shown to other attendees passes through one layer that returns only the venue, the time and a fairness phrase.
- **Inference resistance:** no one sees another attendee's travel time, and a person's own time is rounded to 5 minutes, so a home location cannot be triangulated.
- **Meetup link plus verification:** one shared, unguessable link per meetup grants viewing only; acting requires verification against the invited contact, so a forwarded link gives no power.
- **Agent permissions:** a caller's assistant sees only its own user's data, with levels: suggest only, act within limits, full delegate.
- **Auditability:** every agent action lands in the event log with its reason.

**Shared link visibility:** the venue and time are visible without verification for every meetup, to keep friction low; the page never reveals whether a meetup is anchored to a person. The organiser can reset the link if it spreads too far: the old link stops working and he shares a new one.

**Person anchors:** only the anchor person confirms the anchor and its precision, and can decline. No distances from them are ever shown. The venue is picked from a band (roughly 10 to 15 minutes from them), not the nearest, so it does not pinpoint them.

**Retention:** detailed event logs are kept 90 days, then reduced to anonymous counts used for scoring tuning. Meetups are deleted or anonymised after 12 months.

**Logs never contain** precise points, full phone numbers or emails, or raw link tokens. They reference person\_id and first name; a masked contact ("number ending 1234") is the only contact detail.

**Account deletion:** a person can ask to delete everything: person record, identifiers, profile and saved places, consents, agent grants and device sessions. Past meetups remain for other attendees, showing "a former attendee" with no name, contact or location. Requested via the person's assistant, the review page, or (for guests) the meetup page after verifying. Immediate in the live system, cleared from backups within a fixed short window, and logged without the deleted details. Confirm legal specifics (e.g. GDPR, CCPA) with counsel before launch.

## Groups

The model never assumes two people: attendees are a list from day one. Groups change logic, not schema.

- **Fairness rule:** pairs default to balancing both trips; groups default to keeping the longest trip short.
- **Decision rule:** for pairs the guest accepts (the organiser's request counts as his acceptance); for groups, decisions on the shared page with silence counting as yes, decline opting out, and organiser override.

## One-way doors

| Decision | Why it is hard to reverse | Mitigation |
| --- | --- | --- |
| Location storage | Collected precise data cannot be un-collected; trust depends on it | Short-lived precise points, coarse areas only long term |
| Identity keying | Re-keying people later forces painful merges | Internal person\_id with many identifiers |
| MCP-first, invisible app | Gives up brand presence and direct relationships | Keep the shared meetup page and post-meetup touchpoints |
| Maps provider | Provider IDs leak into scoring and storage | Thin adapters; provider place IDs kept only for a meetup's life; local venue table deferred |
| Two-person shape | A pair-only model means a rewrite for groups | Attendee list and pluggable rules from day one |

## Open questions

- Launch routing and places providers, and what their terms allow us to store.
- Groups: what to do about an attendee who never responds (plan without them after a set time, or organiser decides).

### Provider comparison (for later review, as of Nov 2026)

Figures are from search results and secondary pricing guides; verify on each provider's official pricing and terms pages before deciding.

| Provider | Covers | Free usage | Paid cost (first tier) | Storage and licence considerations |
| --- | --- | --- | --- | --- |
| [Google Maps Platform](https://mapsplatform.google.com/pricing/) | Places, routing, geocoding | Per-SKU monthly caps: 10,000 Essentials, 5,000 Pro, 1,000 Enterprise ([guide](https://storerocket.io/learn/google-maps-api-pricing)) | Place Details $5 per 1,000 at Essentials, $17 at Pro; one Pro field moves the whole call to Pro ([guide](https://mapatlas.eu/blog/google-maps-api-pricing-2026)) | Caching and storage limits in terms not confirmed here; verify. Field masking drives cost |
| [Mapbox](https://www.mapbox.com/pricing) | Search, routing, matrix, isochrone | 100,000 requests a month each for Directions, Matrix, Optimization and Isochrone ([guide](https://superdupr.com/blog/mapbox-pricing)) | $2.00 per 1,000 after the free tier, falling with volume ([guide](https://outmano.com/pricing-page-analyzer/mapbox.com)) | Isochrone API fits our reachable-area design; data subject to Mapbox terms and attribution |
| [Foursquare Places](https://foursquare.com/pricing/) | Places discovery and details | 500 free Pro calls a month from June 1, 2026 ([Foursquare](https://docs.foursquare.com/developer/reference/upcoming-changes)) | About $15 per 1,000 Pro calls ([guide](https://openplacesapi.com/compare/foursquare-places-api)) | Premium fields (photos, tips, hours, ratings) cost more; older guides cite a 10,000 free tier, now superseded |
| [Overture Maps (Places)](https://docs.overturemaps.org/guides/places/) | Open POI dataset | Free open data | None (self-hosted; we pay infrastructure) | Places theme contains no OSM data and no ODbL share-alike obligations; permissive licence ([licence guide](https://peacelovefreedom.com/mapping/how-can-you-use-overtures-recently-released-data/)) |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Open map, POI, routing base | Free open data | None (self-hosted or third-party host) | ODbL share-alike: a publicly distributed derived database must also be offered under ODbL, with attribution ([explainer](https://mapatlas.eu/blog/what-is-osm)) |

**Early read:** with no local venue table at launch, discovery and fresh details come from one hosted places API (Google, Foursquare or Mapbox Search), and a hosted router (e.g. Mapbox Isochrone and Matrix) handles reachable areas and travel times. Overture Places becomes relevant only if a venue table is layered in later.

## Design review findings (Nov 2026)

A staff-level critical review found seven areas. Six are resolved; finding 6 is partly addressed and waits on the provider choice.

| # | Area | Finding | Severity |
| --- | --- | --- | --- |
| 1 | Calendar integration | Invites "from the organiser's calendar" require our service to hold write access to Google or Microsoft calendars (large security scope); iCloud lacks a proper API. Reading RSVPs back for accept/decline and "silence counts as yes" needs webhooks and sync. This is the notification backbone and is undesigned. | High |
| 2 | Post-confirmation changes | No SMS, no push, and no way to push to the organiser's assistant (MCP is request/response). Attendees without a calendar see changes only if the organiser relays them, e.g. a venue closing the day before. | High |
| 3 | Privacy gaps | The unverified link view shows full names, venue and response status to anyone holding the link. Person anchors ("about 5 minutes from Sara") are a stalking vector. Account deletion, event-log retention and PII in logs ("number ending 1234") are undefined. | High |
| 4 | Verification abuse | SMS codes invite SMS-pumping fraud and SIM-swap risk. Need rate limits per number, meetup and IP, plus a spend cap. | Medium |
| 5 | Compute model | "Proposal within seconds" conflicts with "right beats fast". No background job design, cold-cache handling, per-request budget, hosting, data store or observability. | Medium |
| 6 | Data accuracy and terms | Open places data often lacks reliable opening hours; some provider terms may forbid caching travel times, which the cost model relies on. | Medium |
| 7 | Documentation drift | Use case 3 still describes voting; venue attributes still described as learned; other sections lag later decisions. | Low |

**Finding 1 resolved:** the calendar is an optional reflection, not a control. Decisions happen only on the shared page; everyone, the organiser included, uses an optional "Add to my calendar" subscription feed. The service holds no calendar permissions and reads no RSVPs. Remaining risk: feed refresh lag, carried into finding 2.

**Finding 3 resolved:** venue and time stay visible on the shared link (low friction); person anchors are protected through anchor consent, no distances shown and band-based venue choice; the organiser can reset the link; retention is 90 days for detailed logs and 12 months for meetups; logs exclude precise and full contact data; account deletion is defined.

**Finding 2 resolved:** changes are prevented by scheduled re-checks (before proposing, day before, morning of), never applied without the organiser, and announced via page banner, calendar feed title, organiser email, his assistant and a templated relay message. Residual risk accepted: attendees who neither subscribe nor reopen the page depend on the organiser's relay.

**Finding 5 resolved:** see Compute model. Requests stay fast and database-only; heavy work runs in Postgres-queued background jobs started as early as possible; one service and one Postgres; a 5-second target with a come-back-later fallback at about 20 seconds; per-meetup provider call cap and basic metrics.

**Finding 4 resolved:** see Verification safeguards under Guest links and consent. Codes reach only organiser-invited contacts; per-contact, per-meetup, per-organiser and per-IP limits, a US-only allow-list, a global spend cap and the provider's fraud protection cover pumping. SIM swap is accepted as low risk for now.

**Finding 6 partly addressed:** venues are fetched live with fresh hours for the top 5 at decision time and re-checked before the meetup, so open-data gaps no longer matter at launch. Whether the chosen provider allows caching reachable areas stays open under the provider question.

**Finding 7 resolved (Nov 2026):** both docs reconciled. Stale tool names, calendar-invite and directions references, voting on times, learned venue knowledge and feedback were removed; travel-time display, the pair decision rule and data model entities now match across docs.
