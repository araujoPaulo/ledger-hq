# Citizen card data and home page alerts: design

Date: 2026-12-16. Size: small change.

## Intent

The owner wants to tell individual clients that their citizen card (cartão de
cidadão) is about to expire or has expired, as an extra service, and to keep
the card data on file current. Missing an expiry is not serious for the
practice, so an in-app alert is enough.

## Current state

- `Client` holds individual-only fields (`socialSecurityNo`, `dateOfBirth`),
  kept off companies by the `client_kind_fields` CHECK constraint.
- The home page shows totals, obligations and receivables. It has no place for
  other alerts.
- `PATCH /clients/:id` can replace an optional value but not clear it.

## Goals

- An individual client can have a card number and an expiry date, both
  editable when creating and when editing the client.
- The home page has a general Alerts section, shown only when there are
  alerts. Citizen cards are its first alert type.
- Each alert can be marked as "client notified", which hides it.

## Non-goals

- Email, SMS or push notifications.
- Card history, or a stored alert system with its own lifecycle.
- Clearing a saved number or expiry date (existing limitation of the form).
- Finding a client by card number in global search.
- Encrypting the number. It is treated like the tax and social security
  numbers.

## Approaches

1. **Computed alerts, cleared only by a new expiry date.** Simplest, but
   clients already notified stay listed until they renew.
2. **Computed alerts plus a "notified" date on the client. Chosen by the
   owner.** The list shows only who still has to be told. Costs one column and
   one action.
3. **Stored alerts created by a daily job.** Supports state and history for
   many alert types, but is much more code and can drift from the client data.

## Design

### Data

Three nullable columns on `Client`:

| Column | Type | Meaning |
|---|---|---|
| `citizenCardNo` | text | Full 12 characters, upper case, no spaces |
| `citizenCardExpiresOn` | date | Expiry date printed on the card |
| `citizenCardNotifiedOn` | date | Day the owner marked the client as notified |

`client_kind_fields` is recreated so that all three must be null on a company.
Existing rows are unaffected.

The number is one column, not two, so that a change is always validated as a
whole. Number and expiry date are independent: either may be saved alone. With
no expiry date there is no alert.

### Validation

The format is 8 digits, 1 check digit, 2 letters or digits, 1 check digit.
Spaces and lower case are accepted and normalised. The final check digit is
verified over all 12 characters, so a typing error in any part is normally
caught. `00000000 0 ZZ4` is a valid sample number for tests.

### Alert rules

`today` is the UTC calendar date, as in the other reports.

| State | Condition | Alert is shown when |
|---|---|---|
| Expiring | `today <= expiresOn <= today + 14 days` | not yet notified |
| Expired | `expiresOn < today` | not notified, or last notified on or before `expiresOn` |

- A client notified before expiry therefore reappears once after expiry, as
  the prompt to ask for the new card data. Notifying again hides it.
- Saving a different expiry date clears `citizenCardNotifiedOn`. Changing only
  the number does not.
- Archived clients produce no alerts.

The rules live in `packages/domain` as a pure function shared by API and web.

### API

- `GET /alerts` returns the visible alerts, earliest expiry first. Each item
  has a `type` (`CITIZEN_CARD` for now), so other types can be added later.
  A citizen card item carries client id, name, email, phone, expiry date and
  state. It does not carry the card number.
- `POST /clients/:id/citizen-card/notified` sets `citizenCardNotifiedOn` to
  today. It is refused for an archived client, or when the card is neither
  expiring nor expired.
- Client responses include the three new fields. `citizenCardNotifiedOn` is
  not accepted by create or update.

### Screens

Home page, between the totals and the obligations:

```
Alertas
  Maria Silva   Cartão de cidadão expirou a 02/12/2026   912 345 678 · email   [Avisado]
  João Costa    Cartão de cidadão expira a 24/12/2026    913 222 111 · email   [Avisado]
```

- The name opens the client. Phone and email are links. Expired uses the
  danger tone and expiring the warning tone.
- The section renders nothing while loading or when empty. If the request
  fails it shows the usual error message, so a failure is not mistaken for
  "no alerts".

Client form, individuals only: one field for the 8 digits, one for the 4
characters after them, and one for the expiry date. Filling only one of the
two number fields is an error. On renewal the owner changes the second field
and the date.

Client details: card number, and expiry date with an "Expirado" or "A expirar"
badge. The badge stays after the client is notified, with the notified date
beside it.

Texts are added in Portuguese and English. Creating, editing, archiving,
restoring or notifying a client refreshes the alerts.

### Documentation

Add the card number to the plaintext data listed in `docs/security-model.md`,
and the new fields to `docs/architecture.md`.

## Testing

- Domain: number format and check digit; alert states at expiry day, day
  after, 14 and 15 days ahead; reappearance after expiry.
- API: company rejected by both schema and CHECK constraint; new expiry date
  clears the notified date; archived clients excluded; notify action.
- Web: form create and edit, section hidden when empty, notify action,
  details badge.

## Calls made by the builder

These were not discussed with the owner: the card is still valid on its expiry
day, there is no undo for "notified", and the alert omits the card number.
