---
"lefine": patch
"@lefine/cli": patch
---

`lefine strings push --all`: source texts that wait for a person's yes are no longer a failure. A run that is `partial` with nothing dropped and the step `Changed source texts` waiting prints that step's detail (how many, the first keys, the link), goes on with the other languages and exits 0. In `--json`, that language has `waiting: true` and `detail`. Any other `partial` run still stops the push and exits 1.
