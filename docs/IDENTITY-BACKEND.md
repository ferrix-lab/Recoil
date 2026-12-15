# Identity backend — design

**Status: not built. Nothing in Recoil collects an email address today, and this document
describes what must be true before anything does.**

This is a specification, not running code. It exists so the decisions are made before the pressure
of wanting a mailing list, rather than during it.

## The rule this is built around

Two channels, strictly separate, joined by one opaque key.

| | Channel A — anonymous | Channel B — identified |
| --- | --- | --- |
| Default | On | **Off. Always.** |
| Holds | Feature counts, platform, app version | Name, email, consent record |
| Provider | Aptabase (EU) | Your own backend |
| Can answer | "How many, on what, what's breaking" | "Who asked to be contacted" |
| Cannot answer | "Who" — by design, and this must stay true | — |

They join on `install_id` — a random UUIDv4 already generated and stored locally
(see [`TELEMETRY.md`](../TELEMETRY.md)). **Recoil does not currently send it anywhere.** The moment
it does, that is a material privacy change requiring a policy update first.

The payoff: an error report arrives tagged with an `install_id`; if that installation opted in, you
can email the specific person who hit the bug once it is fixed. That is the only reason this
system is worth building — and if you are not going to do that follow-up, do not collect the
address.

## Endpoints

Build `/forget` on day one. Retrofitting erasure into a schema that assumed permanence is how
projects end up unable to honour a request they are legally obliged to honour.

### `POST /subscribe`

```json
{ "email": "...", "name": "optional", "install_id": "uuid" }
```

Stores the record as **unconfirmed** and sends a confirmation email. Never treat this as consent —
anyone can type anyone's address into a form. Returns `202` regardless of whether the address is
already known, so the endpoint cannot be used to test whether someone is subscribed.

### `GET /confirm?token=...`

Single-use token, expires in 24 hours. Marks the record confirmed and **records the timestamp, IP
and user agent of the confirmation**. That record is the evidence of consent; without it you cannot
demonstrate a lawful basis.

### `POST /forget`

```json
{ "email": "..." }
```

Sends a one-click confirmation link, then hard-deletes: the record, the consent log, and any error
reports keyed to that `install_id`. Not a soft delete, not an `is_deleted` flag. Returns `202`
regardless of whether the address existed.

### `GET /me?token=...`

Returns everything held about the requester as JSON. This is the access right, and it costs almost
nothing to implement next to `/forget`.

## Data model

```
subscriber
  id              uuid primary key
  email           text unique not null
  name            text null
  install_id      uuid null          -- nullable: someone may subscribe from the website
  confirmed_at    timestamptz null   -- null means never email this person
  consent_ip      inet null
  consent_agent   text null
  unsubscribed_at timestamptz null
  created_at      timestamptz not null
```

Never store a process name, path, port, or command line in this database. It has a different
sensitivity class from the anonymous channel and a different blast radius if it leaks.

## GDPR

- **Lawful basis: consent.** Not legitimate interest. Consent means unbundled, unambiguous, opt-in,
  and as easy to withdraw as to give.
- **Never pre-check the box.** A pre-ticked opt-in is not consent under GDPR and is not consent in
  any moral sense either.
- **Access and erasure** are `/me` and `/forget` above. Answer within 30 days.
- **Retention:** delete unconfirmed records after 30 days. An address that never confirmed is not a
  lead, it is a liability.
- **Sub-processors** must be listed in [`PRIVACY.md`](../PRIVACY.md) *before* they receive anything —
  the email provider included.

## Email compliance

- **Double opt-in**, per `/confirm` above. It is also the only defence against someone subscribing
  an address they do not own.
- **One-click unsubscribe**, honoured immediately, plus a `List-Unsubscribe` and
  `List-Unsubscribe-Post` header on every broadcast. Gmail and Yahoo require this for bulk senders.
- **A physical postal address** in the footer of every broadcast (CAN-SPAM; also required by most
  ESPs). If you are not comfortable publishing one, you are not ready to send broadcasts.
- **A real sending domain** with SPF, DKIM and DMARC. Never a personal Gmail account: it will land
  in spam, and it ties your personal identity to the project's mail.
- **Transactional and marketing mail must be separable.** A confirmation email is not a newsletter,
  and someone who unsubscribed from one must still receive the other.

## Before writing a line of this

1. The privacy policy names the email provider as a sub-processor.
2. `/forget` and `/me` are in the first commit, not a later one.
3. There is a real answer to "what will I actually send, and how often?" — an unused list is a
   liability with no upside.
