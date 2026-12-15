# Contributed translations

Translations of Kalangu's fixed strings (the "Yes", "Invalid choice",
payment messages and so on) wait here until they are reviewed. **Kalangu
does not load this folder**: pass a translation to your agent yourself, as
the [translation guide](../docs/translating.md) shows. Whether reviewed
languages later ship inside `@kalangu/core` is still open (languages design
§14).

| File | Language | Status |
|---|---|---|
| `wo.draft.json` | Wolof | Machine draft (Gemini, 19 Nov 2026), redrafted by hand by a Wolof speaker (24 Nov), **not reviewed by a second speaker** |
| `ha.draft.json` | Hausa | Machine draft (Gemini, 19 Nov 2026), clear errors fixed by a non-speaker (24 Nov), **not reviewed** |
| `sw.draft.json` | Swahili | Machine draft (Gemini, 19 Nov 2026), clear errors fixed by a non-speaker (24 Nov), **not reviewed** |

A `.draft.json` file is a starting point for a native speaker, never a
translation to use as it is: models are much weaker in these languages than
their fluent output suggests, and nobody who does not speak the language can
tell. Each draft passes `kalangu locale check` (placeholders kept, every key
present), which says nothing about whether the words are right.

## UCS-2 warnings in the drafts

Checked on 13 Dec 2026 with `locale check --complete`: every draft has all
32 messages, keeps every `{placeholder}`, and has 0 errors. On
15 Dec 2026 the `cost.capReached` key was added to each draft (still
unreviewed) and the check passes again at 33 messages. Hausa has 15
warnings and Wolof 9 (Swahili 0), and every warning is the SMS encoding:
letters outside GSM-7 send the whole message as UCS-2 (70 characters per
segment instead of 160). In Hausa those are the hooked letters `ɓ`, `ɗ`
and `ƙ`; in Wolof, `ë`, `ç` and `ó`. One Hausa message
(`payments.unresolved`, 73 characters) also takes 2 UCS-2 segments.

These warnings are not placeholders, missing keys or typos to fix by
stripping letters: Hausa `ɓ`/`b`, `ɗ`/`d` and `ƙ`/`k` are different
sounds (languages design section 2.3), and the shipped French locale
keeps its own UCS-2 warnings for `ê` and `ç` the same way. Whether a
draft should trade its standard spelling for plain ASCII is a choice
for the native speaker who reviews it (the maintainer for Wolof), not
a mechanical fix. Shortening `payments.unresolved` in Hausa is the
same kind of choice, and also waits for that review.

## Reviewing a draft

If you speak one of these languages:

1. Read every string in the draft and correct it. Keep each `{placeholder}`.
2. Run `npx kalangu locale check <file> --verbose` and fix any error.
3. Rename the file to `<code>.json`, set `"reviewed": true` and add your
   name (or handle) as `"reviewedBy"` in `_draft`, and open a pull request.
   A translation counts as reviewed when someone other than its author has
   checked it.

CI runs the checker on every file here, so a lost placeholder fails the
build.
