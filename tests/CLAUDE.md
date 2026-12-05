# Tests Directory

## Overview

All testing-related files including unit tests, integration tests, E2E tests, and test utilities.

**📋 Note:** This test suite has been refactored to use enhanced abstractions and consistent patterns. See the "New Testing Infrastructure" section below for details.

## Structure

### Unit Tests (`tests/unit/`)

- Individual function and component testing
- Pure function tests with Vitest
- Component unit tests with React Testing Library
- Utility function tests

### Integration Tests

- The Supabase-backed integration suite (`tests/integration/`) was removed with Supabase (AC-10).
- Cloudflare behavior is covered by Miniflare tests in `scripts/cloudflare-exit/qualification/` and by the in-memory D1 helper `tests/helpers/d1-sqlite.ts` (built from `d1/migrations`).

### E2E Tests (`tests/e2e/`)

- **✅ Refactored** - End-to-end user journey tests using enhanced Page Objects
- Browser automation with Playwright
- Critical path testing with mocked account APIs (`tests/helpers/api-mocks.ts`)
- Cross-browser compatibility with accessibility checks

### API Tests (`tests/api/`)

- **✅ Refactored** - API route testing using ApiClient with fluent assertions
- Request/response validation with typed responses
- Error handling testing with structured error matching
- Webhook testing using WebhookClient

### Pages (`tests/pages/`)

- **✅ Enhanced** - Page object models extending BasePage with common UI patterns
- Page-specific test utilities with accessibility support
- Component page tests with proper waiting strategies

### Fixtures (`tests/fixtures/`)

- Mock data for testing
- Test database seeds
- Sample files for upload testing
- API response mocks

### Helpers (`tests/helpers/`)

**New Enhanced Testing Infrastructure:**

#### Core Abstractions

- **`ApiClient`** - Fluent API client with typed responses and assertion chaining
- **`AuthenticatedApiClient`** - Pre-configured API client for authenticated requests
- **`WebhookClient`** - Dedicated client for webhook testing with signature handling
- **`setupAuthenticatedStateWithMocks`** (`auth-helpers.ts`) - Browser tests: seeds the user cache and mocks `/api/me`, credit history and checkout
- The Supabase-backed `TestContext`, `TestDataManager`, `UserFactory` and real-database API tests were removed.

#### Enhanced Page Objects

- **`BasePage`** - Rich base class with common UI patterns:
  - Navigation utilities (`goto`, `waitForURL`, `reload`)
  - Modal handling (`waitForModal`, `closeModal`, `clickModalButton`)
  - Toast/notification management (`waitForToast`, `dismissToast`)
  - Form helpers (`fillField`, `clickButton`, `selectOption`)
  - Accessibility checks (`checkBasicAccessibility`, `checkAriaLabels`)
  - Network request waiting (`waitForApiResponse`, `waitForApiRequest`)
  - Loading state management (`waitForLoadingComplete`, `waitForNetworkIdle`)
  - Screenshot and debugging helpers

- `StripeWebhookMockFactory` - Webhook event generation (use WebhookClient)

## New Testing Infrastructure Usage

### ApiClient with Fluent Assertions

```typescript
import { ApiClient } from '../helpers';

test('API endpoint with authentication', async ({ request }) => {
  const api = new ApiClient(request).withAuth(user.token);

  const response = await api.post('/api/checkout', { priceId: 'price_123' });

  // Fluent assertions
  response.expectStatus(200).expectSuccess();
  await response.expectData({ url: expect.any(String) });
});
```

### Enhanced Page Objects

```typescript
import { LoginPage } from '../pages/LoginPage';

test('login flow with enhanced page object', async ({ page }) => {
  const loginPage = new LoginPage(page);

  await loginPage.goto('/');
  await loginPage.openLoginModal();
  await loginPage.assertModalVisible();

  // Enhanced base methods available
  await loginPage.checkBasicAccessibility();
  await loginPage.waitForLoadingComplete();
});
```

## Testing Stack

- **Unit Tests**: Vitest + React Testing Library
- **E2E Tests**: Playwright with enhanced Page Objects
- **API Tests**: Playwright API testing with ApiClient
- **Mocking**: Vitest built-in mocking + WebhookClient
- **Coverage**: Vitest coverage reports

## Key Files

- `vitest.config.ts` - Unit test configuration
- `playwright.config.ts` - E2E test configuration
- `tests/setup.ts` - Global test setup
- `tests/helpers/index.ts` - Barrel exports for all testing utilities
- `tests/pages/BasePage.ts` - Enhanced base page with common UI patterns

## Updated Testing Standards

- ✅ **Use ApiClient** for API testing with fluent assertions
- ✅ **Extend BasePage** for all page objects to get common UI patterns
- ✅ **Prefer semantic waits** over fixed timeouts (`waitForModal` vs `waitForTimeout`)
- ✅ **Include accessibility checks** in E2E tests (`checkBasicAccessibility`)
- ✅ **Test both happy path and error scenarios** with structured assertions
- ⚠️ **Avoid mid-file dynamic imports** in tests - prefer top-level imports or `beforeAll` setup
- Aim for high code coverage (80%+)
- Use descriptive test names that explain the behavior
- Mock external dependencies in unit tests
- Use fixtures for consistent test data

## Commands

- `yarn test` - Run unit tests
- `yarn test:e2e` - Run E2E tests
- `yarn test:api` - Run API tests
- `yarn test:coverage` - Generate coverage report
- `yarn verify:full` - Run all tests + linting + type checking
- `yarn verify` - Run verification suite (recommended before commits)
