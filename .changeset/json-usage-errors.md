---
"lefine": patch
---

With `--json`, stdout is one JSON object in two more cases. A wrong command line (a missing name, an unknown option) prints `{"ok":false,"code":"ERROR","error":"..."}`, with the same exit code as before. `lefine doctor --json --verbose` no longer mixes the analyzer's log into the JSON. An option with no value before another option (`init --create --json`) is an error, not an app named "--json".
