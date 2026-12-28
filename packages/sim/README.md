# @kalangu/sim

A simulated keypad phone for [Kalangu](https://github.com/utachicodes/kalangu)
agents: dial codes, read USSD screens, answer, and receive SMS, in your
terminal or in tests. No gateway account, no network.

> Alpha. The API may change before 1.0.

```sh
npm install --save-dev @kalangu/sim
```

In a terminal:

```ts
import { runTerminal } from "@kalangu/sim";

await runTerminal(agent, { code: "*384*1#", sender: "CLINIC" });
// Dial> *384*1#   x hangs up · sms <text> texts the agent · q quits
```

At `Dial>`, what you type is dialled, as on a real phone; replies to an SMS
start with `sms`, for example `sms 1`. Each incoming SMS shows what it costs:

```
✉ SMS from CLINIC (2 segments, UCS-2 because of ë): ...
```

One character outside the GSM-7 alphabet, such as Wolof `ë` or Hausa `ɓ`,
makes the whole message UCS-2: 70 characters per segment instead of 160.

In tests:

```ts
import { createPhone } from "@kalangu/sim";

const phone = createPhone(agent, { code: "*384*1#" });
await phone.dial("*384*1#");          // { text: "Clinic line\n1. ...", end: false }
await phone.press("1");
phone.hangUp();                        // dial again to resume
phone.onSms((sms) => console.log(sms.text));
```

The simulator replaces the agent's channels with its own, so a real SMS
channel is never called. `input` and `output` take any streams with
`process.stdin`'s and `process.stdout`'s shape; the types do not need
`@types/node`.

To pin whole conversations as golden files, record a transcript and
compare it with `assertTranscriptSnapshot`:

```ts
import { assertTranscriptSnapshot, recordTranscript } from "@kalangu/sim";

const text = await recordTranscript(phone, [
  { type: "dial", code: "*384*1#" },
  { type: "press", input: "2" },
  { type: "press", input: "Is the clinic open on Sunday?" },
]);
await assertTranscriptSnapshot("clinic-en", text, { dir: snapshotsDir });
```

The transcript is plain text: each step, the exact screen, and each
incoming SMS with its encoding and segment count. A changed string or
menu then fails the test with a readable diff. Run the test with
`KALANGU_UPDATE_SNAPSHOTS=1` to rewrite the golden file, review it, and
commit it in the same pull request.

To send a developer a conversation that went wrong, record it as a
session bundle and replay it against their agent:

```ts
import { parseSessionBundle, recordSession, replay } from "@kalangu/sim";

const bundle = await recordSession(phone, [
  { type: "dial", code: "*384*1#" },
  { type: "press", input: "2" },
  { type: "press", input: "Is the clinic open on Sunday?" },
]);
const json = JSON.stringify(bundle, null, 2); // attach this

const result = await replay(parseSessionBundle(json), agent);
result.ok;          // true when every screen and SMS matched
result.diff;        // recorded (-) against replayed (+)
result.maskedSteps; // inputs the agent got as placeholders
```

Redaction happens while the bundle is built:

- Numbers of seven or more digits are masked, the caller's own becomes
  `<caller>`, and the simulated phone's number keeps only its prefix and
  last four digits.
- Typed text becomes x and 0, keeping its length and case, also where a
  later screen or SMS repeats it. Menu numbers and labels the phone offered
  are kept. `freeText: "keep"` keeps typed words, for made-up conversations.
- `mask: ["a name"]` hides anything else, such as data the agent reads from
  its own records. Pass the same list to `replay`.

A bundle is not anonymous, so read it before sharing it. The agent's own
words are kept, and they can tell what was asked. A single typed word that a
screen repeats on its own (the first name out of a full name) can stay, as
can typed text under three characters. A name in `mask`, or a number the
agent holds, that is split across two screens can stay too. A replay needs an empty session
store, and timings are recorded but not reproduced. Where an answer depends
on the words typed, a masked bundle replays differently.

Try it in one paste: the [quick start](https://kalangu.utachi.website/docs/quick-start/).

MIT licensed.
