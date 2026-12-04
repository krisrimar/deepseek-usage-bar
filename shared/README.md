# Shared data

Facts both apps must agree on:

- `holidays.json` — Chinese public holidays, as Beijing dates. A holiday
  suppresses peak billing for the whole day.
- `pricing.json` — DeepSeek's per-model rates, USD per 1M tokens. Off-peak is
  derived as half of peak.
- `api-fixtures/` — recorded response shapes from DeepSeek's endpoints, used by
  both platforms' tests so a wire-format change fails in one place.

The macOS app currently carries its tables in Swift (`Holidays.swift`,
`Pricing.swift`) and does not read these files at runtime. To stop the two
copies drifting, `windows/test/shared.test.js` parses the Swift sources and
fails when a period or rate here is missing there, or vice versa. When the
macOS build grows a resource-loading step, the Swift side should read these
files directly and the drift test can go.
