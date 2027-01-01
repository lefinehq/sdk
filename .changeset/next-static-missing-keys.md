---
"lefine": patch
---

Next.js: static pages now report their server-side missing keys. A static page renders only in `next build`, where the minute-long analytics flush often never came. During the build (`NEXT_PHASE=phase-production-build`) the server sends missing keys only, a batch every 10 s and the rest when the build worker ends. A request to a running server is unchanged.
