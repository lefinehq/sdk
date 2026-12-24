---
"lefine": minor
---

`lefine strings publish` and `lefine strings status` name the languages that still miss texts: "Not live yet: tr misses 1 text of 47: cart.giftWrap". A publish with nothing new says it too. `--json` has the same in `incomplete` (and `notChecked` when the server could not look). The exit code does not change. An older server does not send this, and then nothing new is printed.
