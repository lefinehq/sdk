---
"lefine": patch
---

Every request from a server, edge runtime or React Native app carries `X-Client-Info: lefine/<version> (<runtime>)` (runtime: node, bun, deno, workers, edge, react-native). A browser sends no custom header: it would cost a CORS preflight before the first text, and the manifest already says `?sdk=`.
