---
"lefine": minor
---

`lefine doctor` does not call an app clean when it is not. A language that misses texts is a warning with the names of the first ones, and the score is then 99 or less. So a CI job with `--threshold 100` fails while a translation is missing, once the server reports it; with 99 or less one missing text does not fail it. When the server does not say what misses, Coverage reads "no missing keys, translations not checked" (`translationsChecked: false` in `--json`). A new list, "Look at these too", has texts the scan did not see before: in conditions and template strings in JSX, page metadata, state setters and form errors. They are `info` and never lower the score.
