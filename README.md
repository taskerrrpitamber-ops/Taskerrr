# Taskerrr

Mobility and errands platform launching in Mumbai: rides, Taskerrr Helper, parcels and rentals. A customer app, a driver/helper app, a customer website and an admin dashboard, all on one backend.

**Status:** planning. No code yet.

| Document                                                                 | For             | What's inside                                                                    |
| ------------------------------------------------------------------------ | --------------- | -------------------------------------------------------------------------------- |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md)               | You + AI        | Architecture, data model, core flows, build phases 0–15                          |
| [docs/V1_SERVICES.md](docs/V1_SERVICES.md)                               | You + AI        | Design of Helper, parcels, rentals, scheduled, multi-stop, book for someone else |
| [docs/QUESTIONS.md](docs/QUESTIONS.md)                                   | You             | Questions with defaults (Q1–Q8 answered). Answer the ★ ones first                |
| [docs/DECISIONS.md](docs/DECISIONS.md)                                   | You + AI        | Decision log (Accepted / Proposed)                                               |
| [docs/APP_PERMISSIONS.md](docs/APP_PERMISSIONS.md)                       | You + AI        | What customers, drivers and admins can do in the product                         |
| [docs/ai/AI_RULEBOOK.md](docs/ai/AI_RULEBOOK.md)                         | AI agents       | Coding rules R-01 … R-74                                                         |
| [docs/ai/AI_PERMISSIONS.md](docs/ai/AI_PERMISSIONS.md)                   | AI agents       | GREEN / YELLOW / RED actions in this repo                                        |
| [docs/ai/LOOP_AND_DEADLOCK_RULES.md](docs/ai/LOOP_AND_DEADLOCK_RULES.md) | AI + developers | Stop limits for AI, deadlock / retry / timeout rules for code, tolerance table   |
| [CLAUDE.md](CLAUDE.md)                                                   | Claude Code     | Entry point that loads the AI rules automatically                                |
| [Ride_Booking_Database_Design.pdf](Ride_Booking_Database_Design.pdf)     | —               | The original database design                                                     |
