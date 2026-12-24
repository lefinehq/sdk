---
"lefine": patch
---

`--json` shows the sign-in code. `lefine login --json` and `lefine init --json` print the address and the code on stderr, so a person can approve the sign-in. Before, the command waited and nobody saw the code. Stdout is one JSON object, also when `init` signs in or installs a package on the way.
