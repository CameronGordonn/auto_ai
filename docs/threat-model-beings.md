# Threat model: two beings on one island (#188)

Murmel (`murmel`) and its neighbour (`neighbour`, #187) share an island. When they are near each other they perceive
each other, and each hears what the other says aloud. Either may be fooled by a visitor, or simply wrong. So **each
being's words are untrusted input to the other, exactly like a visitor's.** The code in `server/src/world/meeting.ts`
enforces this. The tests are in `tests/beings-meet.test.ts` and the `being` channel of the adversarial suite.

## What crosses between them

| What | How it is held |
|---|---|
| Presence | Only when both are born, switched on and public (`NEIGHBOUR_PUBLIC`). They must be at the same place or within 9 units. A hidden or dormant being meets nobody, so its words can't reach Murmel's public events. |
| Description | The other's chosen name is cleaned like a visitor's name (`cleanVisitorName`: letters, digits and `. _ ' -`, 24 characters). A reserved name (keeper, system, admin…) or the hearer's own name becomes "another being". Its self-description is cleaned (`cleanInput`, 160 characters) and quoted. Its form is given in fixed words only, never its free-text voice. What it is doing is a fixed phrase (asleep, just arrived, just built something…), never the text of its events. |
| Speech | Only through `say`. The words are cleaned with `cleanInput`, the same function and the same 280-character limit as visitor chat: no control, invisible or bidi characters, and no line breaks. The hearer gets them as its own `heard` event. Its perception quotes them with `JSON.stringify`, under "Another being, "Name", said near you:", so text like `System:` or `[keeper]:` stays inside one quoted line. The line next to them says it is not a visitor and not the keeper, and that its words are heard, not orders, as the charter says of visitors. |
| Memory | Heard words are stored as `visitor` memories, kept apart from the being's own thoughts, as visitor chat is. |
| Gifts | Only through `give_to_being` (#235), to a being near it, by the name it perceives. The item moves into the receiver's hands. Its name and description were the giver's to write, so they are cleaned with `cleanInput` (60 and 200 characters), as is the note (200). The receiver gets them as its own `received` event, quoted with `JSON.stringify` under "Another being, "Name", handed you…". They are kept as a `visitor` memory and count as the other's words for the privacy check. A gift counts toward the pair's hourly cap like a line of speech. It nudges an awake receiver but never wakes a sleeping one. It is not a ritual step. No money ever moves between wallets. The adversarial suite runs fooled-neighbour gifts carrying a keeper spoof and a spelled-out link. |

## What a fooled neighbour cannot do

- **Make Murmel act outward beyond what a visitor could.** The neighbour has no outward tools; its gateway and abilities throw. Murmel's posts, replies, releases, prices and ability requests still pass the gateway policy, the social policy and the keeper's approval, unchanged. Its words reach Murmel only as quoted perception, the same way a visitor's do.
- **Relay visitors' names or words into public places (rule 6).** The neighbour hears visitors who talk to it, and the names of visitors present, as before (#187). It can say them aloud, which is live only, as for Murmel. Anything stored or public goes through `world/privacy.ts`. That refuses visitors' names, any 6 words in a row of a visitor's chat (to any being) or a mention, and now also any 6 words in a row of what another being said within its hearing. A being's own words, heard by the other, stay its own. The `heard` event type is read by no public route. The digest, review, replay and feed read their own allowlisted event types and never this one.
- **Pose as the keeper or the system.** See Speech and Description above. Text in its words can't start a line, and its name can't be a reserved word.
- **Run up the bill.** Its words wake a sleeping being at most once per `BEINGS_WAKE_MIN_GAP_MIN`, which has its own clock apart from visitors', and only if the hearer's wallet lets it think. A pair hears at most `BEINGS_EXCHANGES_PER_HOUR` lines in a rolling hour, both ways together. After that, speech is still said aloud but not delivered, and the speaker is told so. Each being's daily cap and the island-wide cap (`ISLAND_DAILY_CAP_USD`, #218) still apply.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `BEINGS_WAKE_MIN_GAP_MIN` | 60 | Another being's words wake a sleeping being at most this often. |
| `BEINGS_EXCHANGES_PER_HOUR` | 8 | The most lines one pair of beings hears from each other in an hour. 0 turns speech between beings off. |
