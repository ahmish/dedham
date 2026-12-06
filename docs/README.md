# Design docs

Snapshots of the documents Dedham was planned with, exported on 6 December 2026. The live versions are Claude docs and may have moved on since:

| Doc                                                           | What it covers                                                                                             | Live version                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [Use cases and user journeys](use-cases-and-user-journeys.md) | Who uses Dedham and how: the organiser, guests, and the flows from a chat message to the day of the meetup | [Claude doc](https://claude.ai/artifact/9KjkPDCjto4rux4E5Pcwgm) |
| [Technical design](technical-design.md)                       | The full design: data model, identity, privacy, venue selection and the MCP tools                          | [Claude doc](https://claude.ai/artifact/5DySocvXRPfLy4MCXXDw2X) |
| [Execution plan](execution-plan.md)                           | How the prototype was built in five slices, the decisions made, open problems and what was cut             | [Claude doc](https://claude.ai/artifact/YMPAPGkRmJ2Vjx17dmXMcQ) |

The docs use the product's working name, "Meetup Agent".

The use cases and technical design describe the full product. The prototype builds a subset of it and changed some of it along the way: for example, there are no verification codes or calendar feed yet, every trip is timed by car, and the MCP tools ended up as create, get, update and delete. The **execution plan** is the record of what was actually built and why.
