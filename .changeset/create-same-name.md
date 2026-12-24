---
"lefine": minor
---

`lefine init --create "My app"` stops when the workspace already has an app with that name, and says how to connect the folder to it (`npx lefine init --app app_...`, with the `--dir`, `--output`, `--force` and `--json` you used). Before, a second run made a second app. `--new` makes a second app with the same name anyway.
