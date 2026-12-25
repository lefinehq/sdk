---
"lefine": minor
---

`lefine strings push --no-overwrite` and `lefine import --no-overwrite` never replace a text that is in Lefine: only new keys and empty texts are filled, and the kept ones are named (`kept` in `--json`). A text a person saves while the push runs is not replaced either: the push stops. Without the option, a push that would replace texts says how many first, and how many a person wrote or approved when the server says so (`replaces` in `--json`, the warning on stderr).
