# fix226: failed or rolled-back splits no longer leave live sub-skills with no caller (audit item #6)

## The audit's premise, checked
Audit #6 proposed compacting live description pairs with cosine >= 0.98. Measured on index.json (3 Dec): 54 such pairs, and
every one has empty learned effects (32) or empty effects plus a caller (22). Most are NOT duplicates: they are split sub-skills
that carry their parent's description (findSafeSandBlock / isSandBlockSafe / validateBlockExistence all "Safely collects a single
sand block ..."; split entries saved 16-21 Nov). Merging by description cosine would merge different functions. Not done.

## What is actually growing the library
- 393 of 972 live skills are split sub-skills (task "split sp...") that no live skill or candidate calls.
- `_split` ignored the result of saving the rewritten main. Live (logs 29 Nov-3 Dec), 3 of 14 splits:
  `[gate] DUP verifyEscapeSuccess == generateRandomEscapeTarget ... no new file` ->
  `[gate] REJECT escapeColdOceanStall: calls unknown skills verifyEscapeSuccess` ->
  `[psn] split sp1796278127785: 3 sub-skill(s) added; escapeColdOceanStall rewritten and under verification`.
  The other sub-skills stayed live with no caller (calculateEscapePoints, later practised and DEMOTEd).
- `_rollbackRefactor` (candidate rejected after trials) restored the main but retired only an extracted `helper`; a split's
  `subs` were never retired.

## Fix
- `_split`: a rejected rewritten main fails the split (recorded in splitFailures like every other split failure, so the same
  code is not split again) and rolls the refactor back.
- `_rollbackRefactor`: split sub-skills are retired (demoted, kept on disk) by the same rule as the helper: no remaining caller
  (live skill deps or candidate deps).

## Not changed (decision for Mo / Hermes)
- The 393 existing orphans: retiring them is a one-shot change to bots/icefox2000 data.
- Legacy split entries whose description is their parent's (pre-22 Nov) mislead embedding retrieval; the current split path
  takes `// DESCRIPTION:` from the sub-skill but falls back to "sub-skill of <parent>" (2 Dec: two siblings share it).
- toss<N>X number-baked names need argument passing in replay (21 Nov follow-up), a larger design change.
