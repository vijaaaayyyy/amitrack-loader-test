# Sandbox email check

Use Node 20.6 or later. Run `node --test qa/sandbox.test.mjs` from the repository root for offline tests. These tests use fake messages and never launch the registration scripts.

For a read-only check, use a message already in your sandbox with a unique subject for this run. Set these values in the ignored root .env file locally.

```
MAILTRAP_ACCOUNT_ID=
MAILTRAP_INBOX_ID=
MAILTRAP_API_TOKEN=
QA_TO=
QA_SUBJECT=
```

Use a token with permission to read the sandbox. Run `node --env-file=.env qa/sandbox.mjs --live` or redirect stdout to a CSV file. Only one exact recipient and subject match on the first page passes. The check makes one request and stops on HTTP 429. It does not inspect message bodies, open links or prove account verification.

External delivery requires an enabled inbound address or a staging sender configured for this sandbox. A sending token alone cannot route AmiTrack email here. Avoid running signup scripts against random Gmail addresses. Use only QA-owned recipients.
