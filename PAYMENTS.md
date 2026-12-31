# Paystack M-PESA STK setup

The tournament page uses a same-origin backend. The backend sets the amount from the selected event on the server, sends the M-PESA charge to Paystack, verifies transaction status and amount, and validates webhook signatures.

## Run locally

1. Install Node.js 20 or newer.
2. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in its SQL Editor.
3. Copy `.env.example` to `.env`. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the Supabase project's API settings, and set `PAYSTACK_SECRET_KEY` to the Paystack **secret** key for testing.
4. Keep the Supabase service-role key and Paystack secret key only in the server's private `.env`; never put them in HTML/JavaScript or send them in chat.
5. From the project folder run `npm start`.
6. Open `http://localhost:3000/HTML/Tournaments.html` for payments or `http://localhost:3000/HTML/Registration.html` to register/sign in. Do not open the files directly using `file://` or a static preview server.

The server checks Supabase configuration and loads account, payment, and submission records before listening. It will not start if Supabase is unavailable or not configured.

Use the test secret key first. Configure the live secret only on the production server after test payments work.

## Test M-PESA number

When using a test secret key, use Paystack's test M-PESA number `+254 710 000 000`. Paystack's [test payment guide](https://paystack.com/docs/payments/test-payments/) lists it as a test number with no PIN or OTP. A real M-PESA number is declined in Test Mode, and Test Mode does not send a real STK prompt.

## Paystack dashboard

Set the webhook URL to `https://YOUR_PUBLIC_DOMAIN/api/paystack/webhook` and enable `charge.success` and `charge.failed` events. The endpoint verifies `x-paystack-signature` using the server-side secret key. Paystack will send the final event status to this endpoint.

The backend uses Paystack's M-PESA provider code (`mpesa`), Kenya currency (`KES`), and converts the server-controlled KSh event price to the smallest currency unit. The public key is not used for this direct server-side STK charge flow; do not substitute it for the secret key.

After the backend verifies a successful payment, the checkout reveals a Continue button that opens `HTML/eFootball.html`, where users can choose the official Google Play or App Store listing.

Player account details (name, email, phone, contact, and eFootball account name) and scrypt password hashes are stored in the private `player_accounts` table. Payment records are stored in `payments`. Win-proof metadata, payout details, and eFootball account name are stored in `win_submissions`; screenshot images are uploaded to the private `win-proofs` Storage bucket. Row-level security is enabled, and the server uses the service-role key; do not expose that key to the browser. The server accepts one screenshot submission per verified payment. Submission is for manual verification and does not itself send a payout.

Existing records in the project's `data/` directory are not automatically copied to Supabase. The new server uses Supabase as its source of truth; retain and back up the old local data separately until you have decided whether to migrate it.

After saving a win proof, the server can send an SMS alert through Africa's Talking. Set `AFRICASTALKING_USERNAME`, `AFRICASTALKING_API_KEY`, and `ADMIN_NOTIFICATION_PHONE` in the private `.env` file. Use the production account credentials to deliver real SMS; sandbox mode does not deliver messages to a live handset. The notification phone for the site owner is `+254119213772`. `AFRICASTALKING_SENDER_ID` is optional and may require provider approval. Keep the API key private. The SMS contains only the event and local submission ID, not payout details. If the gateway is not configured or rejects the SMS, the proof is still saved and the page reports that the alert was not accepted. An accepted API response confirms gateway acceptance, not handset delivery.

## Match rooms

Submitting the player registration form creates an account containing their name, email, phone number, contact, and eFootball account name, starts an authenticated session, and opens `HTML/MatchRoom.html`. Existing players can sign in from the registration page. Players can join a 1v1 room (2 players), a 4-player tournament room, or an 8-player tournament room. When a room reaches capacity, the "Continue to payment plans" button becomes available. After agreeing in chat, each player can open the matching checkout: KSh 100 for 1v1, KSh 50 for four players, or KSh 20 for eight players. Room records and chat messages are stored in Supabase. Online presence, active room membership, and login sessions remain in memory; inactive members are removed after 45 seconds, and a server restart clears active rooms and logs users out. Saved room and message records remain in Supabase for review.

## Important

The app must be served over HTTPS in production. Keep `.env` private and back up the Supabase project. The webhook confirms payments asynchronously; a browser redirect or phone prompt alone is not treated as proof of payment.
