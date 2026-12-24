---
"lefine": minor
---

A person's yes is not lost when the wait ends. When asking is on in Lefine, the CLI prints the command for later before it waits, for example `npx lefine strings publish --yes --approval apr_...`. If the terminal closes or an agent stops the run, that command does the same thing, once. `strings publish`, `init --create` and `content push` take `--approval <id>` now. An empty or malformed id is refused before anything is sent. The other commands that ask first print their command too, with `--project`, `--dir`, `--api-url` and `--json` when you used them.
