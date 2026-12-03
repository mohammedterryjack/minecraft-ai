# fix234: API lint cache keyed by the API signatures a skill calls

## Evidence (live, 3 Dec 2026 18:17 GMT deploy of fix232/233)
- First step started 18:17:56 and was still running at 18:28 with 831 `coder:_stageCode` lint-only stagings and no
  step end. Caller: `_queueApiLintRepairs` (fix67), run when `_apiSignature()` differs from the last pass.
- fix233 added one world helper (`getLoadedRadius`). `_apiSignature()` hashes every API signature, so the whole
  clean-lint cache (`progress.apiLint.clean`) was discarded and all non-merged learned skills (~1,500) were re-linted
  one by one inside the step.

## Root cause
The cache key was the whole API, but a skill's lint against the API depends only on the API names it calls (unknown
calls are what fix67's lint reports). Any unrelated API addition invalidated every entry.

## Fix
- `_apiUseSignature(e)`: hash of the current signature of each name the skill calls (non-API names recorded as absent).
- A clean entry holds while the skill hash and its use signature are unchanged (`_apiLintStillClean`). Entries written
  before fix234 (no use signature) hold only under the exact API they were linted under, then gain a use signature.
- The repair-time re-lint (fix71) records the use signature too.

## Tests
`test/fix234-api-lint-cache.test.js`; fix67, fix71, fix78 pass.
