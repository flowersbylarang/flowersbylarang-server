# Flowers by Lara API

## Local setup

1. Copy `.env.example` to `.env` and set `MONGODB_URI` and a random `SESSION_SECRET` of at least 32 characters.
2. Set `ADMIN_BOOTSTRAP_EMAIL` and `ADMIN_BOOTSTRAP_PASSWORD` to create the first staff account. The bootstrap user is created only when the database has no staff accounts.
3. Run `npm ci`, then `npm run dev` from this directory.
4. Set `VITE_API_BASE_URL=http://localhost:4000` in each frontend's local environment file.

Payment initialization requires `PAYSTACK_SECRET_KEY`. Configure the Paystack webhook at `/api/payments/paystack/webhook`; unless `PAYSTACK_WEBHOOK_SECRET` is set separately, the API validates signatures with the Paystack secret key. Paystack hosted checkout offers card and bank transfer. The merchant's dashboard controls whether Paystack passes processing fees to customers.

Customer quote and order return links use `FRONTEND_BASE_URL`. Staff invitation links use `ADMIN_CLIENT_URL`. `ALLOWED_ORIGINS` must include the exact deployed customer and admin origins so session cookies and API calls are accepted.

## Commands

- `npm run dev` starts the API with TypeScript watch mode.
- `npm run typecheck` checks the TypeScript source.
- `npm run build` emits the production server to `dist/`.
- `npm start` runs the built server.

The service health check is `GET /health`. It reports HTTP 503 until MongoDB is connected.
