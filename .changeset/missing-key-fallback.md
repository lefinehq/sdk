---
"lefine": minor
---

A text missing in a language falls back instead of showing its key: first to the language it is a regional variant of when that is published (`de-CH` to `de`), then to the app's source language. It is formatted in the language it came from, and the miss is still reported (`onError`, missing-key analytics). `createTranslator` takes `fallback`; the provider's props carry only the fallback texts the language lacks. README: "When a text is missing".
