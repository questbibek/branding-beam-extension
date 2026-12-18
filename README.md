# BEAM Quick Credentials

A Chrome extension for the sales team. It gets your **BrandingBeam workspace token** and a
**WhatsApp channel's instance ID** in one click, while you're logged in to BrandingBeam.

## Install (Load unpacked)

1. Download or clone this folder.
2. Open `chrome://extensions` and switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose this folder.
4. Pin the extension: click the puzzle icon, then the pin next to **BEAM Quick Credentials**.

To update later, replace the folder and click the ↻ button on the extension's card.

## Using it

1. Log in to BrandingBeam (`brandingbeam.com` or `app.brandingbeam.com`) and open your workspace.
   The extension only works while you're logged in. If you aren't, the popup and settings show
   just a **Log in to BrandingBeam** button. It also checks with BrandingBeam that your login is
   still valid, not just that a cookie exists. A token you saved earlier stays saved and works
   again as soon as you log back in.
2. Click the extension icon, then **Get my workspace token**. The extension opens
   **Settings › API Access** and does the clicks for you (**New Token**, names it
   *"Quick Credentials – your email – date"*, **Create Token**). Your token then appears in a card
   at the top right with a **Copy to clipboard** button. It's also saved in the extension, so after
   this the popup copies it for you. You only do this once per workspace.
3. Get an instance ID in one of these ways:
   - **On a channel page** (`…/channels/<id>`), a chip appears at the bottom right:
     **Copy** copies the instance ID, and **Token + ID** copies both.
   - **In the popup**, the channel open in the current tab is already selected. You can also
     search all channels by name or phone and click one.
   - **New channel** tab: type a name, confirm, and you get the new instance ID straight away,
     plus the QR code to scan (WhatsApp › Settings › Linked devices › Link a device).
4. **Connect a disconnected channel.** Disconnected channels have a **Connect** button in the list
   (and a "N need Connect" filter). The channel card also has **Connect — show QR**. Have the
   customer scan the QR. It refreshes every 20 s, and the card turns green when the channel is
   connected. A connected channel can only be re-paired with **Re-login** in BEAM, so the card
   links there.
5. **Instance API key.** The channel card shows the current key's prefix (BEAM never shows the
   full key again). **Generate API key** creates one and shows it **once** with **Copy** and
   **Copy key + instance ID**. It's never saved. If the channel already has a key, the button
   *replaces* it, with a red warning: anything using the old key (and its webhook integration)
   stops working immediately. Only do that for new channels or with the customer's agreement.
   The card also shows the **Instance name** (e.g. `40288f62-hairplay-ckes`), which is what
   BEAM's Quick Reference calls "Instance".

"Copy token + ID" puts this on the clipboard:

```
Workspace token: sswt_…
Instance ID: 9e107e7b-3106-…
```

### Which ID is the instance ID?

It's the UUID in the channel's address, `brandingbeam.com/channels/<this>`. That's what the
extension copies. The value labelled **Instance** under API Access on a channel page
(e.g. `40288f62-name-97798…`) is the internal session name, and that's *not* the one to use.

## If "Get my workspace token" doesn't work

Your BrandingBeam role may not be allowed to create tokens. In that case either ask a workspace
admin to raise your role, or create a token by hand:

1. In BrandingBeam, open **Settings › API Access › New Token**.
2. Copy the `sswt_…` value (it's shown only once).
3. Open the extension's settings (⚙ in the popup) and paste it under **Paste a token instead**.

## How it works

- **Token creation** clicks through the real API Access page in your logged-in tab and reads
  the token from the "Workspace Token Created" dialog. It only runs on a tab the popup opened
  in the last 5 minutes, and only once. (The chip's **Token + ID** button, when no token is saved
  yet, makes the same request directly through your session without leaving the page.)
- **Everything else** uses BrandingBeam's documented API at `https://api.brandingbeam.com/api`
  with the `X-Workspace-Token` header: `GET /v1/instances`, `GET /v1/instances/:id`,
  `POST /v1/instances`, `GET /v1/instances/:id/qr`, `GET /v1/instances/:id/status` and
  `POST /v1/instances/:id/api-key` (only behind a confirm). The extension never deletes
  anything and never changes webhooks or settings.
- Tokens are stored only in `chrome.storage.local`, one per workspace, and are sent only to
  BrandingBeam. Nothing is logged, and there's no analytics or remote code.

## Security notes for admins

- A workspace token can create, change and delete channels through the API. Each salesperson
  gets their own token, so you can revoke one person's in **Settings › API Access** without
  affecting anyone else.
- **Create** sets up a real WhatsApp instance. The popup asks for confirmation and blocks double clicks.
- If the dashboard changes how it signs you in (the `ss_ws_token` cookie), one-click token
  creation will stop working, but pasting a token in Settings will still work.
