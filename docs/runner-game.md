# Runner game scores

This reference describes the score rules of the runner game in the hero section of the web: which
scores the API accepts, which runs it stores, how the leaderboard and the rank are computed, and
what the daily cleanup deletes. It is for developers who change the game or the
`apps/api/src/runner-score/` module.

The game is the pixel runner "Doruč projekt" (the robot Terminál) in
`apps/web/src/features/runner-game/`. The rules and their constants are in
`apps/api/src/runner-score/runner-score.rules.ts`.

## Endpoints

| Endpoint                              | Who    | What it does                                                                          |
| ------------------------------------- | ------ | ------------------------------------------------------------------------------------- |
| `POST /public/runner-scores/runs`     | Public | Starts a run; its score can later claim only the time passed since the start.         |
| `POST /public/runner-scores`          | Public | Submits the score of a run with a name. The run is consumed, so it can be saved once. |
| `GET /public/runner-scores/top`       | Public | The leaderboard, see [Leaderboard and rank](#leaderboard-and-rank).                   |
| `GET /public/runner-scores/rank`      | Public | The place a score would take.                                                         |
| `GET /runner-scores`                  | Admin  | All runs, hidden ones included, with search by name. Permission `runner_scores.read`. |
| `PATCH /runner-scores/:id/visibility` | Admin  | Hides or shows a run. Permission `runner_scores.update`.                              |
| `DELETE /runner-scores/:id`           | Admin  | Deletes a run. Permission `runner_scores.delete`.                                     |

The admin page _Skóre ze hry_ lists the runs, searches by name, hides, shows and deletes them.

## Submitting a score

After a lost run the player enters a name of one to three uppercase letters or digits
(`^[A-Z0-9]{1,3}$`). The score is saved with Space or Esc.

**Plausibility.** The game gives a point for every whole second, so a score can never be lower than
the number of seconds. The upper bound is the lower of two lines: 6 points a second plus 100, or 7
points a second plus 20 (`maxPlausibleScore`). The values were measured on the game engine (step of
120 Hz, courses with seeds 1 to 150, desktop and phone, with and without the veteran start, a robot
that never crashes, and every bonus found):

- Over a whole run the pace stays below 6 points a second (at most about 6.7 in the first two
  minutes, 5.4 to 5.7 by the 15th minute) and needs at most 76 extra points.
- At the start it never exceeds 7 points a second by more than 3 points.
- Real players score 4 to 6 points a second.

A script that really waits can submit the highest plausible score. This is an accepted risk; the
admin can hide a score.

**Short runs.** A run shorter than 5 seconds (`MIN_KEPT_RUN_SECONDS`) is accepted but not stored
(`200 { kept: false, minSeconds: 5 }`). Such runs end long before the leaderboard; the game submits
every run, also without a name.

**Rate limits per IP address.** At most 240 run starts and 240 submissions in 10 minutes.

## Daily caps on stored runs

Besides the rate limits, the API stores within 24 hours (a fixed window from the first counted run):

| Cap                                           | Value | Constant                                | Redis key                       |
| --------------------------------------------- | ----- | --------------------------------------- | ------------------------------- |
| Runs from one IP address                      | 200   | `MAX_KEPT_RUNS_PER_IP_PER_DAY`          | `runner-score:kept:ip:<ip>`     |
| Runs of all players together                  | 2000  | `MAX_KEPT_RUNS_PER_DAY`                 | `runner-score:kept`             |
| Runs over the caps that enter the leaderboard | 100   | `MAX_LEADERBOARD_RUNS_OVER_CAP_PER_DAY` | `runner-score:kept:leaderboard` |

- An address over its own cap does not use the shared cap, so one address cannot exhaust it.
- Over a cap, a run is stored only when it enters the leaderboard (a higher score than the 10th
  place, or the leaderboard is not full), and at most 100 such runs in 24 hours. Without that limit,
  concurrent submissions would read the same 10th place and a script could raise its score point by
  point.
- At most 2100 rows are created a day. When the caps are used up, not even a real record is stored
  that day.
- Other runs get the same answer as a short run (`200 { kept: false, minSeconds: 5 }`), and the game
  goes on unchanged.
- The first time the shared cap or the leaderboard limit is exceeded in a window, the API logs a
  warning.
- The counters are atomic `INCR` commands in Redis (`RateLimitService`), so concurrent requests
  cannot exceed them. When a counter fails, it lets the run through like the other rate limits; a
  full Redis outage fails the submission already when it reads the run.

The keys get the `REDIS_KEY_PREFIX` of the environment ([configuration.md](configuration.md#redis-key-prefix)).

## Leaderboard and rank

- **Leaderboard:** `GET /public/runner-scores/top` returns the 10 best visible **runs** (rows with
  `nick`, `score` and `seconds`, the length of the run), not the best score of each name. One name
  can appear several times, and one player can fill the whole leaderboard.
- **Ties:** of two equal scores, the older run comes first, then the lower `id`. An equal score does
  not enter a full leaderboard.
- **Rank:** 1 plus the number of visible runs with the same or a higher score. At most 50 000 runs
  are counted (`MAX_RANK_COUNTED`), so the public query reads a bounded part of the index even when
  the cleanup is off. With the cleanup on, the table exceeds that number by at most the runs stored
  since the last cleanup, so only the rank of the worst runs can be inexact. The game shows the rank
  as a plain number; with a lower bound such as 1000, every worse run would show the same place.

## Score cleanup

A daily BullMQ job (`runner-score-cleanup`, 03:30 UTC) deletes old runs from the bottom of the
table. Its constants are in `runner-score.rules.ts`; the job is in
`runner-score-cleanup.service.ts`.

**What it deletes.** Visible runs older than 30 days (`SCORE_RETENTION_DAYS`, by the database clock)
whose score is below the 999th best visible run.

**What it always keeps:**

- the 999 best visible runs (`PROTECTED_BEST_RUNS`), ties at the boundary included;
- every run of the last 30 days, unless the count limit below applies;
- every hidden run.

**Count limit.** When more than 50 000 visible runs remain after the old ones are deleted
(`MAX_VISIBLE_RUNS`), the job also deletes younger runs from the bottom (lowest score first, of
equal scores the newer run first) down to 50 000. It never deletes the 999 best or hidden runs, and
it logs a warning with the number it deleted this way.

The leaderboard and the rank of every score from the 999th place up do not change with a cleanup.
The rank of a worse score is counted only from the kept runs, so it can improve after a cleanup; it
only shows how far the run is from the leaderboard.

**Safeguards:**

- It never goes below 999 visible runs (checked before every batch).
- At most 50 000 rows are deleted per run (`MAX_DELETED_PER_CLEANUP`); then it logs a warning.
- It deletes in batches of 1000.
- The retention is at least 7 days. Unsafe constants stop the API at start
  (`assertCleanupLimits`).
- It does not run when the database clock and the API clock differ by more than 5 minutes.
- Each batch holds a transaction-scoped advisory lock, so two concurrent runs take turns.

The log lists the number of deleted and remaining visible runs.

**Turn it off:** set `RUNNER_SCORE_CLEANUP_ENABLED=false` on the API service
([configuration.md](configuration.md#runner-score-cleanup)). The scheduler is removed at start, and a
job already queued does nothing.
