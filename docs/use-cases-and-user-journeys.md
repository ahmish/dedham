# Meetup Agent – Use Cases & User Journeys

An MCP-first service that lets a person's existing AI assistant arrange a fair, convenient place to meet. The app is nearly invisible: it lives where the user already is (their messages and assistant), with one shared meetup page for guests and an optional calendar feed. Schemas, data model and decisions live in the companion doc, Meetup Agent – High-Level Technical Design.

## Guiding principles

- **Pick first, tweak after.** Lead with one confident recommendation and a short reason, plus two backups. Only ask a question when a wrong guess is costly (e.g. travel mode).
- **Guess, then confirm with one tap.** Infer starting points and times from context; never make people fill in forms.
- **Privacy by default.** No attendee ever sees another's starting point, area or travel time; each sees the venue, the time and their own trip. The agent reads only what the user chooses to share.
- **Asynchronous context.** The agent reads a shared chat snippet after the fact; it is not a participant in the thread.
- **Guest-friendly.** One shared meetup link per meetup, the same for two people or ten, sent once by the organiser. Opening it shows shared details; acting requires a one-time verification code to the invited phone or email.
- **Language stays with the user's assistant.** Our service uses no LLMs at runtime. Chat understanding happens in the organiser's own assistant; the guest page uses taps, saved places, current location and address or place search with autocomplete. "Something else" offers fixed options: quieter, closer to me, different time, cheaper.

## Actors

- **Ahmed** – organiser, uses an AI assistant connected to the service.
- **Sara** – guest, may or may not have a connected assistant.
- **Assistant** – Ahmed's AI assistant (e.g. phone or chat assistant).
- **Meetup MCP** – this service: MCP tools for the organiser's assistant, plus the shared meetup page for attendees.
- **Maps/Places API** – routing, travel times, venue search.
- **Calendar** – optional: anyone can subscribe to a per-meetup feed; the service never accesses calendar accounts.

## MCP tool surface

Four tools, all called by the organiser's assistant; guests use the shared page. Full schemas are in the technical design doc.

| Tool | Purpose |
| --- | --- |
| create\_meetup | Invitees, time or window, the organiser's starting point and the zone; returns the shared link |
| get\_meetup | Status, who we're waiting on, the proposal, anything needing attention |
| respond\_to\_proposal | The organiser accepts, declines or asks for Something else |
| update\_meetup | One change per call: time, starting point, invitees, contact fix, approve a backup, reset the link, cancel |

## Use case 1 – Coffee catch-up from a text thread (core)

**Trigger:** Ahmed and Sara agree over text: "It's been ages, let's catch up over coffee."

**Context:** Ahmed starts from home in North Attleboro, MA; Sara from her office in Cambridge, MA. Neither knows the area in between.

**Flow:**

1. Ahmed shares the snippet with his assistant or taps "Plan this".
2. The assistant extracts who, rough when ("Tuesday after work") and intent (coffee), confirms Ahmed's own starting point in one tap, then calls create\_meetup with Sara invited by phone. Creating the meetup counts as Ahmed's acceptance of the first proposal; he can still ask for Something else.
3. The service returns one shared meetup link. Ahmed sends it in their thread.
4. Sara opens the link, sees the shared details, taps "That's me" and verifies with a code sent to the invited phone. Her device is remembered.
5. Sara taps "Work, Cambridge, transit". As the last to respond, she sees the proposal immediately: "Café X in Dedham, Tue 4pm, about 25 min for you, a similar trip for Ahmed, quiet."
6. Sara taps "Works for me". Optionally each of them taps "Add to my calendar"; Ahmed's assistant shows him the same button. The venue address opens in each person's maps app.

**Success:** Agreed venue and time in under a minute of attendee effort, with no research by either person.

```mermaid
sequenceDiagram
    actor Ahmed
    actor Sara
    participant A as Ahmed's Assistant
    participant M as Meetup MCP
    participant L as Shared Meetup Page
    participant J as Background jobs
    participant P as Maps/Places API
    Ahmed->>Sara: "Let's catch up over coffee"
    Sara->>Ahmed: "Yes! Tuesday after work?"
    Ahmed->>A: Share snippet / "Plan this"
    A->>A: Extract attendees, time, intent
    A->>Ahmed: Confirm "North Attleboro, driving"?
    Ahmed->>A: Yes
    A->>M: create_meetup(Sara by phone, Tue PM, coffee, Ahmed's origin)
    M-->>A: Shared meetup link
    M->>J: Prepare Ahmed's reachable area
    Ahmed->>Sara: Link in their thread
    Sara->>L: Opens link, taps "That's me"
    L->>Sara: Code to invited phone
    Sara->>L: Enters code, confirms "Work, Cambridge, transit"
    L->>J: Build proposal
    J->>P: Places search in overlap, travel times, hours for top 5
    J-->>L: Café X, Dedham, Tue 4pm + reason
    Sara->>L: Works for me
    A->>M: get_meetup (when Ahmed asks)
    M-->>A: Confirmed: Café X, Tue 4pm
    opt Calendar reflection
        Sara->>L: Add to my calendar
        A-->>Ahmed: Same Add to my calendar link
    end
```

## Use case 2 – Inferring starting points

**Goal:** Know where each person is coming from without asking outright.

**Signals, in order of preference:** for the organiser, his own assistant infers from the chat and anything it can see (e.g. his calendar) and passes a structured starting point. For a guest: a saved place if she has claimed her identity, otherwise current location (often wrong for future plans) or address search. The service never reads calendars itself.

**Experience:** When there is a saved place, the page shows "Coming from Work, Cambridge?" with Yes / Change. The guest with no history chooses current location, a saved place, or an address or place search with autocomplete; no free text is interpreted.

```mermaid
sequenceDiagram
    actor Sara
    participant L as Shared Meetup Page
    participant M as Meetup service
    Sara->>L: Opens link, verifies
    L->>M: Any saved place for Sara?
    alt Returning person with a saved place
        M-->>L: "Coming from Work, Cambridge?"
        Sara->>L: Yes (one tap)
    else No history
        L-->>Sara: Current location, or search an address
        Sara->>L: Picks "Cambridge, Kendall Square"
    end
    Sara->>L: Travel mode: transit
    L->>M: Area cell + short-lived precise point
```

## Use case 3 – Settling the time

**Variants:**

- **Already agreed** ("Tuesday at 4"): taken from the snippet by the organiser's assistant.
- **Rough window** ("next week, after work"): the service picks one sensible time and proposes it together with the venue. Nobody votes on slots.
- **Free/busy available:** if attendees' own assistants share free/busy (opt-in), the service picks the first slot everyone is free.
- **Different time:** tapping Something else → different time offers the next best one or two slots.

Note: the chosen time drives the starting-point inference (Tuesday 4pm means Sara is at the office).

```mermaid
sequenceDiagram
    participant A as Ahmed's Assistant
    participant M as Meetup MCP
    actor Sara
    participant L as Shared Meetup Page
    A->>M: create_meetup(window = next week, after work)
    Note over M: Picks one time: agreed, then shared free/busy, then first weekday after work
    Sara->>L: Confirms starting point
    M-->>L: Café X, Tue 4pm (venue + time together)
    alt Works
        Sara->>L: Works for me
    else Different time
        Sara->>L: Something else: different time
        M-->>L: Next best slot: Wed 5pm
        Sara->>L: Works for me
    end
```

## Use case 4 – Venue problem after confirmation

**Flow:** A scheduled re-check (day before, morning of) finds the venue closed. The meetup goes back to Planning and the best still-fair backup is prepared, but nothing changes until Ahmed approves it, by email link or through his assistant. The page shows a banner, then the new proposal; Ahmed relays a ready-made message in the thread; attendees re-accept on the page; subscribed calendars update themselves.

```mermaid
sequenceDiagram
    participant J as Scheduled re-check
    participant P as Maps/Places API
    participant M as Meetup service
    actor Ahmed
    participant A as Ahmed's Assistant
    participant L as Shared Meetup Page
    actor Sara
    J->>P: Day-before hours check for Café X
    P-->>J: Closed Tuesday
    J->>M: Back to Planning, prepare best backup
    M-->>Ahmed: Email alert, one-tap approve
    M-->>L: Banner: "Café X is closed. Ahmed's choosing a new spot."
    Ahmed->>A: Approve backup
    A->>M: update_meetup(approve_backup)
    M-->>L: New proposal: Café Y, same time
    A-->>Ahmed: Ready-made message for the thread
    Ahmed->>Sara: "Café X is closed, moved to Café Y, same time"
    Sara->>L: Works for me
    Note over L: Subscribed calendar feeds update (may lag)
```

## Venue selection – how a pick is made

The service picks a venue in five steps: gather inputs, set the search zone, search, score, then explain. The zone comes from one of two modes: an anchored zone the attendees agreed on, anchored to a place ("let's meet in Boston") or a person ("somewhere near Sara"), or, by default, the fair travel-time overlap. An anchored zone wins even when it is less fair for one person, because they chose it; fairness then only breaks ties between venues inside it.

```mermaid
flowchart TD
    A[1. Collect inputs<br/>starting areas, travel modes,<br/>time, intent e.g. coffee,<br/>any named anchor] --> Z{2. Anchor agreed?}
    Z -- Place<br/>'meet in Boston' --> Y[Anchored zone<br/>the place's bounds]
    Z -- Person<br/>'near Sara' --> P[Resolve Sara's location<br/>at meeting time: office vs home]
    P --> Q[Sara confirms anchor, one tap:<br/>current location, saved place<br/>or address search; can decline]
    Q --> R[Anchored zone<br/>band about 10-15 min from Sara,<br/>not the nearest venue]
    Z -- None --> B[Reachable area per person<br/>start at 20 min each<br/>Ahmed by car, Sara by transit]
    B --> C{Overlap holds<br/>3+ good venues?}
    C -- No --> D[Widen by 10 min,<br/>up to 60]
    D --> B
    D -- Still none at 60 --> X[Say too far apart;<br/>suggest anchoring]
    C -- Yes --> E[Fair zone]
    Y --> F[3. Search<br/>one places search in zone,<br/>max ~20]
    R --> F
    E --> F
    F --> G[Exact travel times<br/>for top 10-15]
    G --> H[4. Score with versioned config]
    H --> H1[Fairness:<br/>travel times close together<br/>tie-breaker only when anchored]
    H --> H2[Total effort:<br/>shorter overall; anchor person's<br/>trip first when person-anchored]
    H --> H3[Quality:<br/>ratings, good for chatting]
    H --> H4[Practical fit:<br/>parking, walk from station]
    H1 & H2 & H3 & H4 --> K[Fresh hours for top 5;<br/>drop any closed]
    K --> I[5. Choose and explain<br/>pick + templated reason<br/>+ 2 varied backups]
    I --> J[Attendees confirm]
```

**Person anchor and privacy:** Sara shares a precise point with the service only. Ahmed sees only the venue, never a distance from Sara or her location. The venue is chosen from a band (roughly 10 to 15 minutes from her), not the nearest, so it does not pinpoint her; she can decline the anchor.

In the Ahmed and Sara example, Sara's transit options pull the fair zone towards a commuter rail stop such as Dedham or Readville rather than the map midpoint near Norwood.

## Alternative considered – Calendar invite as the channel (superseded)

We considered calendar invites as the main channel and dropped them: the service would need calendar write access, invites require an email address (so phone-invited guests get nothing), and invites are poor at collecting input. The calendar is now only an optional per-meetup feed anyone can subscribe to from the shared page.

## Attendee notification journey (guest: Sara)

Sara never gets an SMS from the service except a verification code she has just requested. One shared meetup link reaches her from Ahmed in their thread. When she is the last to respond, the proposal appears on the page in the moment. The calendar is an optional reflection she can add from the page; it updates itself but nothing depends on it.

1. **Invite:** Ahmed posts the shared meetup link in their thread.
2. **Verify once:** "That's me", then a code to the phone Ahmed invited; the device is remembered.
3. **Proposal, in the moment:** Ahmed has already confirmed his starting point, so when Sara taps hers the page shows "Café X, Dedham, Tue 4pm, about 25 min each" with Works for me / Something else.
4. **Confirmation:** the page shows the confirmed plan with the venue address, which opens in her maps app. Optionally, "Add to my calendar".
5. **Change** (only if needed): after Ahmed approves a backup, the page shows the new proposal to re-accept; a subscribed calendar updates itself, possibly with delay; Ahmed relays it in their thread.

Opt-in messages (leave now, running late, feedback) are out of scope for now.

```mermaid
sequenceDiagram
    actor Ahmed
    actor Sara
    participant L as Shared Meetup Page
    participant M as Meetup MCP
    participant C as Sara's Calendar (optional)
    Ahmed->>Sara: Shared link in their thread
    Sara->>L: "That's me" + verification code
    Sara->>L: Confirms starting area
    L->>M: Both starting points known
    M-->>L: Proposal shown immediately
    Sara->>L: Works for me
    opt Add to my calendar
        Sara->>C: Subscribe to meetup feed
    end
    opt Venue or time changes
        M-->>L: New proposal on page
        M-->>C: Feed updates (may lag)
        Ahmed->>Sara: Relays change in thread
        Sara->>L: Re-accepts on page
    end
```

## Shared meetup page

One page behind one link serves every attendee. It deliberately repeats the calendar details so it stands on its own for people without a calendar.

**Anyone with the link sees:** the meetup title, the time (or "Tue around 4" until settled), the venue name and address once proposed (opens in their maps app), attendees' full names and whether each has responded, and a "That's me" button.

**A verified attendee can also:** add or change their starting point (saved place, current location or address search); accept; tap Something else (quieter, closer to me, different time, cheaper); or decline.

**The organiser can also:** see who has not responded and override the decision.

**Never shown:** other people's starting points or travel times, and no directions. A verified attendee sees only their own travel time, rounded. Each person gets directions from their own maps app via the venue address.

## Group flow (three or more attendees)

The same link and page scale to groups; only the last responder sees the proposal in the moment, and the calendar brings everyone else back.

1. **Spark:** Ahmed, Sara and Dev agree in a group chat to get coffee next week.
2. **Setup:** Ahmed's assistant creates the meetup with Sara and Dev invited by phone, and confirms Ahmed's starting point.
3. **One link, sent once:** Ahmed posts the link in the group chat.
4. **Sara verifies and responds:** her page then says "Waiting for Dev." She can tap "Add to my calendar" so the plan appears there when ready.
5. **Dev verifies and responds last:** the proposal appears on his page immediately.
6. **Everyone updated:** the page shows the plan; subscribed calendars update themselves; Ahmed can post "Plan's ready" in the group chat.
7. **Deciding:** on the page only: Works for me, Something else or decline. Silence counts as yes; Ahmed can override.

```mermaid
sequenceDiagram
    actor Ahmed
    actor Sara
    actor Dev
    participant L as Shared Meetup Page
    participant M as Meetup MCP
    participant C as Subscribed Calendars (optional)
    Ahmed->>M: create_meetup(Sara, Dev by phone)
    Ahmed->>Sara: Link in group chat
    Ahmed->>Dev: Same link in group chat
    Sara->>L: Verify + starting point
    L-->>Sara: "Waiting for Dev"
    Sara->>C: Add to my calendar (optional)
    Dev->>L: Verify + starting point (last)
    M-->>L: Proposal shown to Dev immediately
    M-->>C: Feed updates: Café X, address
    Ahmed->>Sara: "Plan's ready" in group chat
    Note over Sara,Dev: Decide on the page. Silence = yes; decline or Something else to opt out
```

Open: what to do about an attendee who never responds (plan without them after a set time, or organiser decides).

## Out of scope for the first slice

Groups larger than two, anchored zones (place or person), accounts beyond the organiser's assistant, venue-side agents and marketplace bidding, proactive "you're both in Chicago" suggestions, and reservations beyond simple links. The prototype covers coffee, two people and the fair zone, matching the technical design; groups and anchors are designed above and already in the schema.
