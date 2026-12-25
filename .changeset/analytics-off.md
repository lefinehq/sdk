---
"lefine": minor
---

SDK analytics are off by default. Nothing is recorded, sent or added to the manifest request until the app passes `analytics` (`{}` is enough; Strings then takes the workspace from the manifest). Before, an app that never named `analytics` reported as soon as the manifest named its workspace, and Content always did.
