---
"lefine": patch
---

Each language is downloaded once. The loader no longer asks for `messages.ir.json` next to `translations.json` (the same texts, compiled), which doubled the download per language. The verified texts are compiled locally, once per version. A compiled form saved with a device copy or snapshot is still used.
