---
"lefine": patch
---

A key is never printed. With a line break inside the key (a bad paste), the error text of the request had the whole key in it. Now the CLI takes off spaces and line breaks around a key, refuses a broken one before any call, and says where it came from: `LEFINE_TOKEN`, `--token` or the saved key. A `--token` typed at the wrong place (`--project --token=...`) is not repeated in the error.
