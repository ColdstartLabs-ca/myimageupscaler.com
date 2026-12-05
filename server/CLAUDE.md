# Server Directory

## Overview

Server-side code including API handlers, middleware, and external service integrations.

## Structure

### Services (`server/services/`)

- Business logic and data processing
- External API integrations
- Utility functions for server operations

### Cloudflare (`server/cloudflare/`)

- D1 database queries and operations
- Durable Object credit authority bindings
- R2 and cutover helpers

### Stripe (`server/stripe/`)

- Payment processing logic
- Webhook handlers
- Subscription management

### Analytics (`server/analytics/`)

- Event tracking implementation
- Analytics service integrations
- Data aggregation logic

### Middleware (`server/middleware/`)

- Request processing middleware
- Authentication checks
- Error handling middleware

### Monitoring (`server/monitoring/`)

- Baselime error monitoring setup
- Performance tracking
- Health check endpoints

## Key Rules

- All server-side code only (never exposed to browser)
- Use environment variables from `.env.prod` (no `NEXT_PUBLIC_` prefix)
- Implement proper error handling and logging
- Validate all input data
- Use TypeScript with strict typing
- Server components and API routes should be lightweight

## Security

- Never expose sensitive data
- Implement proper authentication checks
- Validate and sanitize all inputs
- Use HTTPS-only cookies for sensitive data
- Implement rate limiting where appropriate
